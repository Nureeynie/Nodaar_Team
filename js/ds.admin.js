/* Nodaar DS — admin screens
   Review queue, review+score, users (full CRUD), units (3 core units),
   tasks & OKRs, meetings, ideas, scores & periods, calendar & leave,
   library admin, channels. */
(function () {
  const { $, $$, esc, S, sb, nameOf, lateBy } = window.DS;
  const { todayLagos, fmtDT, fmtD } = window.DS.fmt;
  const toast = window.DS.toast;
  const IC = window.DS.icons;

  const EDGE_USER_FN = 'https://xzrczuoxlujzmztkupbz.supabase.co/functions/v1/create-user';

  const CORE_UNITS = [
    {
      name: 'Product Operations',
      remit: 'Technology',
      dropdownLabel: 'Product Operations (Technology)',
      matchRe: /^(product\s*operations.*|technology|product|engineering.*)$/i,
      description: 'Technology & product unit — software engineering, platform architecture, product development, and technical operations.',
    },
    {
      name: 'User Acquisition',
      remit: 'Growth & Users',
      dropdownLabel: 'User Acquisition',
      matchRe: /^(users?\s*acquisitions?|growth|marketing|users?)$/i,
      description: 'User and reseller acquisition, growth campaigns, onboarding, and customer retention.',
    },
    {
      name: 'Internal Operations',
      remit: 'Operations',
      dropdownLabel: 'Internal Operations',
      matchRe: /^(internal\s*operations|operations)$/i,
      description: 'Internal operations, day-to-day team coordination, supplier & service delivery, finance, and logistics.',
    },
  ];

  const SECTIONS = [
    'Product Operations (Technology)',
    'User Acquisition',
    'Internal Operations',
    'Operations',
    'Team',
    'Reseller',
    'Supplier',
    'Customers',
    'Social Media',
    'Logistics',
    'Finance',
    'Mission and Vision',
    'Research',
    'Product/App',
    'Others',
  ];
  const TASK_STATUS = ['To do', 'In progress', 'In review', 'Done'];
  const FB_STATUS = ['Submitted', 'Approved', 'In progress', 'Implemented', 'Rejected'];

  // ── helpers ──
  const normTaskStatus = (s) => {
    const k = String(s || 'To do').trim().toLowerCase();
    if (k === 'in progress') return 'In progress';
    if (k === 'in review') return 'In review';
    if (k === 'done') return 'Done';
    return 'To do';
  };
  const tagFor = (s) => {
    const t = String(s || '');
    if (['Rejected', 'Dismissed', 'Declined', 'Off Track'].includes(t)) return 'alert';
    if (['Approved', 'Done', 'Implemented', 'Scored', 'Resolved', 'On Track'].includes(t)) return 'ok';
    if (['Submitted', 'Open', 'In progress', 'In Progress', 'In review', 'In Review', 'At Risk'].includes(t)) return 'brand';
    return 'muted-tag';
  };
  const statusTag = (s, extra) => `<span class="tag ${tagFor(s)}">${esc(s || '—')}${extra ? ' ' + esc(extra) : ''}</span>`;

  function emptyState(big, hint, cta) {
    return `<div class="empty"><div class="big">${esc(big)}</div><div class="hint">${esc(hint)}</div>${cta || ''}</div>`;
  }

  function unitOptionLabel(u) {
    if (!u) return 'Unit';
    if (/^product\s+operations$/i.test(String(u.name || '').trim())) {
      return 'Product Operations (Technology)';
    }
    return u.name;
  }

  function unitRemitBadge(u) {
    const nm = String(u?.name || '').trim();
    if (/^product\s+operations/i.test(nm)) return '<span class="tag brand">Technology</span>';
    if (/^users?\s+acquisition/i.test(nm)) return '<span class="tag brand">Acquisition</span>';
    if (/^internal\s+operations/i.test(nm)) return '<span class="tag brand">Operations</span>';
    return '';
  }

  function sortUnitsCanonical(list) {
    const rank = (name) => {
      const n = String(name || '').trim();
      for (let i = 0; i < CORE_UNITS.length; i++) {
        if (n.toLowerCase() === CORE_UNITS[i].name.toLowerCase() || CORE_UNITS[i].matchRe.test(n)) return i;
      }
      return 99;
    };
    return [...(list || [])].sort((a, b) => {
      const ra = rank(a.name), rb = rank(b.name);
      if (ra !== rb) return ra - rb;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  // Idempotent live synchronization of the 3 official organizational units when an Admin loads units
  let coreUnitsSynced = false;
  async function ensureCoreUnits(existingUnits) {
    if (coreUnitsSynced || !window.DS.auth?.isAdminProfile?.()) return existingUnits;
    coreUnitsSynced = true;
    try {
      let current = [...(existingUnits || [])];
      const defaultLead = current.find(u => u.lead_id)?.lead_id || S.user?.id || null;
      let mutated = false;

      for (const spec of CORE_UNITS) {
        const exact = current.find(u => String(u.name || '').trim().toLowerCase() === spec.name.toLowerCase());
        if (exact) {
          if (!exact.description) {
            await sb.from('units').update({ description: spec.description }).eq('id', exact.id);
            mutated = true;
          }
          continue;
        }
        const legacy = current.find(u => spec.matchRe.test(String(u.name || '').trim()));
        if (legacy) {
          const { error } = await sb.from('units').update({
            name: spec.name,
            description: spec.description,
          }).eq('id', legacy.id);
          if (!error) {
            legacy.name = spec.name;
            legacy.description = spec.description;
            mutated = true;
            try {
              await sb.from('channels').update({
                display_name: spec.name,
                description: `Private unit channel for ${spec.dropdownLabel}`,
              }).eq('unit_id', legacy.id);
            } catch {}
          }
        } else {
          const { data: created, error } = await sb.from('units').insert({
            name: spec.name,
            description: spec.description,
            lead_id: defaultLead,
          }).select('id,name,description,lead_id').single();
          if (!error && created) {
            current.push(created);
            mutated = true;
          }
        }
      }

      if (mutated) {
        const { data: refreshed } = await sb.from('units').select('id,name,description,lead_id');
        if (refreshed) current = refreshed;
      }
      return current;
    } catch {
      return existingUnits;
    }
  }

  window.DS.unitOptionLabel = unitOptionLabel;
  window.DS.sortUnitsCanonical = sortUnitsCanonical;

  // Data loaders
  async function loadPeople() {
    const { data } = await sb
      .from('profiles')
      .select('id,email,full_name,phone,role,access_level,active,must_change_password,status,department,created_at')
      .order('full_name');
    return (data || []).filter(p => p.department !== '__deleted__');
  }

  async function loadUnits() {
    const { data } = await sb.from('units').select('id,name,description,lead_id').order('name');
    const synced = await ensureCoreUnits(data || []);
    return sortUnitsCanonical(synced);
  }

  async function loadPositions() {
    const { data } = await sb.from('positions').select('id,title').order('title');
    return data || [];
  }

  async function ensurePositionId(titleStr) {
    const clean = String(titleStr || '').trim();
    if (!clean) return null;
    const { data: found } = await sb.from('positions').select('id').eq('title', clean).maybeSingle();
    if (found?.id) return found.id;
    const { data: created } = await sb.from('positions').insert({ title: clean }).select('id').single();
    return created?.id || null;
  }

  async function audit(action, target, oldv, newv) {
    try {
      await sb.from('audit_log').insert({
        actor_id: S.user.id,
        action,
        target,
        old_value: oldv == null ? null : String(oldv),
        new_value: newv == null ? null : String(newv),
      });
    } catch (e) { /* audit is best-effort */ }
  }

  async function notifyAdmins(subject, title, body, linkTab) {
    try {
      const { data: admins } = await sb.from('profiles').select('id').eq('access_level', 'Admin').eq('active', true);
      for (const a of (admins || [])) {
        if (a.id === subject) continue;
        try { await sb.from('notifications').insert({ user_id: a.id, type: 'admin', title, body: body || null, link_tab: linkTab || null }); }
        catch (e) { /* best-effort */ }
      }
    } catch (e) { /* best-effort */ }
  }

  async function notifyUser(userId, type, title, body, linkTab) {
    if (!userId) return;
    try { await sb.from('notifications').insert({ user_id: userId, type, title, body: body || null, link_tab: linkTab || null }); }
    catch (e) { /* best-effort */ }
  }

  /* ============================================================
     ADMIN DASHBOARD
     ============================================================ */
  window.renderAdminDashboard = async function (v) {
    const date = todayLagos();
    const [people, units, periodInfo] = await Promise.all([
      loadPeople(),
      loadUnits(),
      window.DS.ensureActivePeriods(),
    ]);
    const active = people.filter(p => p.active !== false);
    const [pending, todayReports, tasks, meetings, fb, blockers, scores, umRes, mergedAtt] = await Promise.all([
      sb.from('daily_reports').select('id', { count: 'exact', head: true }).in('status', ['Submitted']),
      sb.from('daily_reports').select('id,user_id,status,is_late,missed_report').eq('report_date', date),
      sb.from('tasks').select('id,title,status,due_date,assignee_id'),
      sb.from('meetings').select('id,title,starts_at,ends_at,meeting_date,start_time,end_time,unit_id').order('starts_at', { ascending: false }).limit(12),
      sb.from('weekly_feedback').select('id,status,type').in('status', ['Submitted', 'Open']),
      sb.from('daily_reports').select('id,user_id,blockers').eq('report_date', date).not('blockers', 'is', null),
      sb.from('weekly_scores').select('user_id,weighted_total,manual_override,period_id,scored_at,periods:period_id(label,locked)').order('scored_at', { ascending: false }).limit(60),
      sb.from('unit_members').select('user_id,unit_id'),
      window.DS.loadMergedMeetingReports(),
    ]);

    const unitMap = Object.fromEntries(units.map(u => [u.id, u.name]));
    const um = umRes.data || [];
    const allTasks = tasks.data || [];
    const overdue = allTasks.filter(t => t.status !== 'Done' && t.due_date && t.due_date < date);
    const submittedToday = (todayReports.data || []).length;
    const missedToday = (todayReports.data || []).filter(r => r.missed_report).length;
    const openBlockers = (blockers.data || []).filter(b => b.blockers && b.blockers.trim());
    const pendingMeetingReports = (mergedAtt || []).filter(a => a.hasSubmittedReport && !a.scored);
    const totalPendingReviews = (pending.count || 0) + (fb.data || []).length + pendingMeetingReports.length;

    const latest = {};
    for (const s of (scores.data || [])) {
      if (!latest[s.user_id]) latest[s.user_id] = s;
    }

    const lagosHour = Number(new Date().toLocaleString('en-US', { timeZone: 'Africa/Lagos', hour: 'numeric', hour12: false }));
    const greetWord = lagosHour < 12 ? 'Good morning' : lagosHour < 17 ? 'Good afternoon' : 'Good evening';
    const firstName = String(S.profile?.full_name || S.user?.email || 'Admin').trim().split(/\s+/)[0];

    v.innerHTML = `
      <div class="welcome-hero">
        <div style="min-width:0;flex:1">
          <div class="welcome-hero-title">${esc(greetWord)}, ${esc(firstName)}</div>
          <div class="welcome-hero-sub">Startup operations command center for <b>${fmtD(date)}</b> · Active cycle <b>${esc(periodInfo.weekLabel)}</b></div>
          <div class="welcome-hero-pills">
            <span class="tag brand">${active.length} active members</span>
            <span class="tag">${units.length} units</span>
            <span class="tag">${submittedToday}/${active.length} reports today</span>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn accent sm" data-go="meetings">+ Schedule meeting</button>
          <button type="button" class="btn sm" style="background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.24);color:#fff" data-go="tasks">+ Assign task</button>
          <button type="button" class="btn sm" style="background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.24);color:#fff" data-go="users">+ Add user</button>
          <button type="button" class="btn sm" id="adm-clear-demo-btn" style="background:rgba(196,50,28,.26);border-color:rgba(252,165,165,.45);color:#FEE2E2" title="Clear all demo or test activity records">Clear records</button>
        </div>
      </div>

      <div class="stat-grid">
        <div class="stat ${totalPendingReviews ? 'accent' : ''}"><div class="num">${totalPendingReviews}</div><div class="cap">Waiting for review</div></div>
        <div class="stat ok"><div class="num">${submittedToday}<span class="muted" style="font-size:18px">/${active.length}</span></div><div class="cap">Daily reports today</div></div>
        <div class="stat ${pendingMeetingReports.length ? 'accent' : ''}"><div class="num">${pendingMeetingReports.length}</div><div class="cap">Meeting reports to score</div></div>
        <div class="stat ${overdue.length || missedToday ? 'alert' : ''}"><div class="num ${(overdue.length || missedToday) ? 'alert-text' : ''}">${overdue.length}</div><div class="cap">Overdue tasks</div></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Needs your attention</h3>
            <p class="small muted" style="margin-top:2px">Actionable items across daily reports, post-meeting attendance reports, ideas, and tasks</p>
          </div>
          <button class="btn accent sm" data-go="review">Open review queue</button>
        </div>
        <div class="row-list">
          <div class="row">
            <div class="row-main"><div class="t">${pending.count || 0} daily standup reports waiting</div><div class="s">Approve with a score, or reject and ask for a resubmission.</div></div>
            <button class="btn sm" data-go="review">Review</button>
          </div>
          <div class="row">
            <div class="row-main"><div class="t">${pendingMeetingReports.length} post-meeting attendance &amp; understanding reports</div><div class="s">Check clock-in/out times, what members understood, and score their participation.</div></div>
            <button class="btn sm" data-go="review">Inspect &amp; score</button>
          </div>
          <div class="row">
            <div class="row-main"><div class="t">${openBlockers.length} open blockers flagged today</div><div class="s">Members flagged something preventing progress today.</div></div>
            <span class="tag ${openBlockers.length ? 'alert' : 'muted-tag'}">${openBlockers.length} flagged</span>
          </div>
          <div class="row">
            <div class="row-main"><div class="t">${(fb.data || []).length} weekly ideas and problems awaiting decision</div><div class="s">Approve, mark in progress, or reject with a clear reason.</div></div>
            <button class="btn sm" data-go="ideas">Decide</button>
          </div>
          <div class="row">
            <div class="row-main"><div class="t">${overdue.length} overdue tasks</div><div class="s">Deliverables past their due date and not yet completed.</div></div>
            <button class="btn sm" data-go="tasks">Open tasks</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Per-member performance</h3>
            <p class="small muted" id="adm-perf-sub" style="margin-top:2px">Latest scored period for active team members across units</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="tag muted-tag" id="adm-perf-pg">Page 1 of 1</span>
            <button class="btn sm ghost" data-go="users">Manage users</button>
            <button class="btn sm" data-go="scores">All scores</button>
          </div>
        </div>
        ${active.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-perf-q" type="search" placeholder="Search member name or email…" aria-label="Search member performance">
            <select class="input rf-select" id="adm-perf-unit" aria-label="Filter by unit">
              <option value="">All units</option>
              ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
              <option value="__unassigned__">Unassigned</option>
            </select>
            <select class="input rf-select" id="adm-perf-sort" aria-label="Sort members">
              <option value="name">Sort: Name A–Z</option>
              <option value="score_desc">Sort: Highest score</option>
              <option value="score_asc">Sort: Lowest score</option>
              <option value="unscored">Sort: Unscored first</option>
            </select>
          </div>
          <div id="adm-perf-body"></div>
        ` : emptyState('No members yet', 'Create users so the team can start reporting.', '<button class="btn primary sm" data-go="users">Create a user</button>')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Upcoming meetings</h3>
            <p class="small muted" style="margin-top:2px">Next scheduled team and unit syncs</p>
          </div>
          <button class="btn sm ghost" data-go="meetings">All meetings</button>
        </div>
        ${(meetings.data || []).length ? `
          <div class="table-wrap">
            <table class="ds ds-compact">
              <thead>
                <tr>
                  <th>Meeting</th>
                  <th>Target Unit</th>
                  <th>Date &amp; Time</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${(meetings.data || []).map(raw => {
                  const m = window.DS.meeting(raw);
                  return `
                    <tr>
                      <td><span class="cell-primary">${esc(m.title)}</span></td>
                      <td class="col-nowrap"><span class="tag muted-tag">${esc(unitMap[m.unit_id] || 'Everyone')}</span></td>
                      <td class="col-nowrap">${fmtDT(m.starts_at)}</td>
                      <td class="col-actions"><button class="btn sm" type="button" data-go="meetings">Open</button></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : emptyState('No upcoming meetings', 'Create one and invite a unit or individual members.')}
      </div>`;

    if (active.length) {
      let perfPage = 1, perfQ = '', perfUnit = '', perfSort = 'name';
      const renderPerfBody = () => {
        const body = $('#adm-perf-body', v);
        if (!body) return;
        const filtered = active.filter(p => {
          const memUnits = um.filter(m => m.user_id === p.id);
          if (perfUnit === '__unassigned__' && memUnits.length > 0) return false;
          if (perfUnit && perfUnit !== '__unassigned__' && !memUnits.some(m => m.unit_id === perfUnit)) return false;
          if (perfQ) {
            const hay = `${nameOf(p)} ${p.email || ''} ${memUnits.map(m => unitMap[m.unit_id] || '').join(' ')}`.toLowerCase();
            if (!hay.includes(perfQ)) return false;
          }
          return true;
        }).sort((a, b) => {
          const sa = latest[a.id] ? Number(latest[a.id].manual_override ?? latest[a.id].weighted_total) : null;
          const sbVal = latest[b.id] ? Number(latest[b.id].manual_override ?? latest[b.id].weighted_total) : null;
          if (perfSort === 'score_desc') return (sbVal ?? -1) - (sa ?? -1);
          if (perfSort === 'score_asc') return (sa ?? 999) - (sbVal ?? 999);
          if (perfSort === 'unscored') return (sa == null ? 0 : 1) - (sbVal == null ? 0 : 1) || nameOf(a).localeCompare(nameOf(b));
          return nameOf(a).localeCompare(nameOf(b));
        });
        const pg = window.DS.paginate(filtered, perfPage, 10, 'adm-dash-perf');
        const pgEl = $('#adm-perf-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Unit(s)</th>
                    <th>Access</th>
                    <th>Latest Period</th>
                    <th>Period State</th>
                    <th>Score</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(p => {
                    const s = latest[p.id];
                    const val = s ? (s.manual_override ?? s.weighted_total) : null;
                    const initials = window.DS.getInitials(nameOf(p));
                    const myUnits = um.filter(m => m.user_id === p.id).map(m => unitMap[m.unit_id]).filter(Boolean);
                    return `
                      <tr>
                        <td>
                          <div class="cell-user">
                            <div class="cell-avatar ${p.access_level === 'Admin' ? 'admin' : ''}">${esc(initials)}</div>
                            <div class="cell-stack">
                              <span class="cell-primary">${esc(nameOf(p))}</span>
                              <span class="cell-secondary">${esc(p.email || '—')}</span>
                            </div>
                          </div>
                        </td>
                        <td class="col-nowrap">
                          ${myUnits.length
                            ? `<div class="cell-tags">${myUnits.map(un => `<span class="tag muted-tag">${esc(un)}</span>`).join('')}</div>`
                            : '<span class="muted small">Unassigned</span>'}
                        </td>
                        <td class="col-nowrap"><span class="tag ${p.access_level === 'Admin' ? 'brand' : 'muted-tag'}">${esc(p.access_level || 'Member')}</span></td>
                        <td class="col-nowrap">${s ? `<b>${esc(s.periods?.label || '—')}</b>` : '<span class="muted">No period yet</span>'}</td>
                        <td class="col-nowrap">${s ? (s.periods?.locked ? '<span class="tag muted-tag">Locked</span>' : '<span class="tag ok">Open</span>') : '<span class="muted">—</span>'}</td>
                        <td class="col-nowrap">${val != null ? `<span class="tag ok"><b>${val}/100</b></span>` : '<span class="tag muted-tag">Not scored</span>'}</td>
                        <td class="col-actions">
                          <div class="cell-actions">
                            <button class="btn sm" type="button" data-go="scores">Scores</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-dash-perf')}
          </div>
        ` : `<div class="empty"><div class="hint">No team members match your filter.</div></div>`;
        $$('[data-go]', body).forEach(b => b.addEventListener('click', () => window.DS.navigate(b.dataset.go)));
        window.DS.bindPagination(body, (p) => { perfPage = p; renderPerfBody(); });
      };
      $('#adm-perf-q', v)?.addEventListener('input', (e) => { perfQ = e.target.value.toLowerCase().trim(); perfPage = 1; renderPerfBody(); });
      $('#adm-perf-unit', v)?.addEventListener('change', (e) => { perfUnit = e.target.value; perfPage = 1; renderPerfBody(); });
      $('#adm-perf-sort', v)?.addEventListener('change', (e) => { perfSort = e.target.value; perfPage = 1; renderPerfBody(); });
      renderPerfBody();
    }

    $('#adm-clear-demo-btn', v)?.addEventListener('click', async () => {
      const ok = await window.DS.confirmModal({
        title: 'Clear all demo & activity records',
        message: 'This will remove all reports, meetings, attendance logs, tasks, OKRs, ideas/problems, scores, library links, leave requests, calendar events, chat messages, notifications, and audit logs. Your team accounts, 3 core units, roles, channels, and score weights will be kept intact.',
        confirmLabel: 'Clear all records',
        isAlert: true,
      });
      if (!ok) return;
      const btn = $('#adm-clear-demo-btn', v);
      if (btn) { btn.disabled = true; btn.textContent = 'Clearing…'; }
      await window.DS.purgeWorkspaceRecords({ cutoffIso: null });
      window.DS.loadReviewBadge?.();
      window.DS.loadNotifBadge?.();
      toast('✓ All demo and activity records removed.');
      window.DS.navigate('dashboard');
    });

    $$('[data-go]', v).forEach(b => {
      if (b.closest('#adm-perf-body')) return;
      b.addEventListener('click', () => window.DS.navigate(b.dataset.go));
    });
  };

  /* ============================================================
     REVIEW QUEUE
     ============================================================ */
  window.DS.registerRoute('review', {
    title: 'Review queue',
    sub: 'Daily reports, meeting reports, ideas and problems awaiting a decision',
    render: async (v) => { await window.renderReviewQueue(v); },
  });

  window.renderReviewQueue = async function (v) {
    const people = await loadPeople();
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const [{ data: allReports }, { data: allFeedback }, mergedAtt, { data: meetings }] = await Promise.all([
      sb.from('daily_reports').select('*').order('submitted_at', { ascending: false }).limit(600),
      sb.from('weekly_feedback').select('*').order('created_at', { ascending: false }).limit(400),
      window.DS.loadMergedMeetingReports(),
      sb.from('meetings').select('id,title,starts_at,ends_at,meeting_date,start_time,end_time'),
    ]);

    const mmap = Object.fromEntries((meetings || []).map(m => [m.id, m]));

    const pendingItems = [];
    const archiveItems = [];

    for (const r of (allReports || [])) {
      const entry = {
        kind: 'daily',
        kindLabel: 'Daily report',
        id: r.id,
        ts: r.submitted_at || r.report_date,
        monthKey: (r.report_date || r.submitted_at || '').slice(0, 7),
        who: pmap[r.user_id],
        late: r.is_late,
        lateMin: r.late_minutes,
        missed: r.missed_report,
        status: r.status,
        score: r.score,
        title: fmtD(r.report_date),
        sub: window.DS.plainText(r.doing_today || r.did_yesterday || '').slice(0, 130),
      };
      if (r.status === 'Submitted') pendingItems.push(entry);
      else archiveItems.push(entry);
    }

    for (const f of (allFeedback || [])) {
      const entry = {
        kind: 'feedback',
        kindLabel: f.type === 'idea' ? 'Idea' : 'Problem',
        id: f.id,
        ts: f.created_at,
        monthKey: (f.created_at || '').slice(0, 7),
        who: pmap[f.user_id],
        late: false,
        status: f.status,
        score: f.score,
        title: f.title || (f.type === 'idea' ? 'Weekly Idea' : 'Weekly Problem'),
        sub: window.DS.plainText(f.content || '').slice(0, 130),
        feedback: f,
      };
      if (['Submitted', 'Open'].includes(f.status)) pendingItems.push(entry);
      else archiveItems.push(entry);
    }

    for (const a of (mergedAtt || [])) {
      if (!a.hasSubmittedReport) continue;
      const m = mmap[a.meeting_id];
      const ph = m ? window.DS.meetingPhase(m) : null;
      const st = (a.attended && a.clock_in && ph) ? window.DS.calcClockStats(a.clock_in, a.clock_out, ph.schedStartHHMM) : null;
      const summaryText = a.attended
        ? `${a.clock_in ? `In ${a.clock_in} → Out ${a.clock_out || '—'} · ` : ''}${window.DS.plainText(a.understanding || a.contribution || a.rawNote || '')}`
        : `Absent: ${window.DS.plainText(a.absence_reason || a.rawNote || '')}`;
      const tsVal = a.submitted_at || a.created_at || m?.starts_at || new Date().toISOString();
      const entry = {
        kind: 'meeting',
        kindLabel: 'Meeting report',
        id: `${a.meeting_id}~${a.user_id}`,
        ts: tsVal,
        monthKey: String(m?.starts_at || tsVal).slice(0, 7),
        who: pmap[a.user_id],
        late: Boolean(st?.isLateEntry),
        lateMin: 0,
        lateCustom: st?.isLateEntry ? st.punctuality : '',
        status: a.scored ? (a.score != null ? 'Approved' : 'Returned') : 'Submitted',
        score: a.score,
        title: m?.title || 'Meeting',
        sub: summaryText.slice(0, 130),
        att: a,
      };
      if (!a.scored) pendingItems.push(entry);
      else archiveItems.push(entry);
    }

    const allMonths = [...new Set([...pendingItems, ...archiveItems].map(i => i.monthKey).filter(Boolean))].sort().reverse();

    let queueMode = 'pending'; // 'pending' | 'archive'
    let filterKind = '';
    let filterWho = '';
    let filterMonth = '';
    let filterTiming = '';
    let reviewQuery = '';
    let reviewSort = 'oldest';
    let reviewPage = 1;

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3 id="rq-heading">${pendingItems.length} item${pendingItems.length === 1 ? '' : 's'} waiting</h3>
            <p class="small muted" id="rq-sub" style="margin-top:2px">Daily scrums, post-meeting attendance reports, and weekly ideas</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <div class="filter-chips" role="tablist" aria-label="Queue or Archive">
              <button type="button" class="filter-chip active" data-rq-mode="pending">Waiting for review <span class="chip-count">${pendingItems.length}</span></button>
              <button type="button" class="filter-chip" data-rq-mode="archive">Reviewed archive <span class="chip-count">${archiveItems.length}</span></button>
            </div>
            <span class="tag muted-tag" id="rq-pg-tag">Page 1 of 1</span>
          </div>
        </div>

        <div class="rq-toolbar">
          <div class="filter-chips" id="rq-kind-chips" role="tablist" aria-label="Filter queue by type"></div>
        </div>

        <div class="record-filters">
          <input class="input rf-search" id="rq-q" type="search" placeholder="Search member, title, date, or summary…" aria-label="Search records">
          <select class="input rf-select" id="rq-who" aria-label="Filter by member">
            <option value="">All members</option>
            ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
          </select>
          <select class="input rf-select" id="rq-month" aria-label="Filter by month">
            <option value="">All months</option>
            ${allMonths.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
          </select>
          <select class="input rf-select" id="rq-timing" aria-label="Filter by timing">
            <option value="">All timings</option>
            <option value="ontime">On time</option>
            <option value="late">Late / Missed</option>
          </select>
          <select class="input rf-select" id="rq-sort" aria-label="Sort records">
            <option value="oldest">Sort: Oldest first</option>
            <option value="newest">Sort: Newest first</option>
            <option value="score_desc">Sort: Highest score</option>
            <option value="score_asc">Sort: Lowest score</option>
          </select>
          <button type="button" class="btn sm ghost rf-reset hidden" id="rq-reset">Reset</button>
        </div>

        <div id="rq-table-body"></div>
      </div>
    `;

    function renderReviewView() {
      const source = queueMode === 'archive' ? archiveItems : pendingItems;
      const counts = {
        all: source.length,
        daily: source.filter(i => i.kind === 'daily').length,
        meeting: source.filter(i => i.kind === 'meeting').length,
        feedback: source.filter(i => i.kind === 'feedback').length,
      };
      const chipsWrap = $('#rq-kind-chips', v);
      if (chipsWrap) {
        chipsWrap.innerHTML = `
          <button type="button" class="filter-chip ${filterKind === '' ? 'active' : ''}" data-rq-chip=""><span>All</span><span class="chip-count">${counts.all}</span></button>
          <button type="button" class="filter-chip ${filterKind === 'daily' ? 'active' : ''}" data-rq-chip="daily"><span>Daily reports</span><span class="chip-count">${counts.daily}</span></button>
          <button type="button" class="filter-chip ${filterKind === 'meeting' ? 'active' : ''}" data-rq-chip="meeting"><span>Meeting reports</span><span class="chip-count">${counts.meeting}</span></button>
          <button type="button" class="filter-chip ${filterKind === 'feedback' ? 'active' : ''}" data-rq-chip="feedback"><span>Ideas &amp; problems</span><span class="chip-count">${counts.feedback}</span></button>
        `;
        $$('[data-rq-chip]', chipsWrap).forEach(chip => chip.addEventListener('click', () => {
          filterKind = chip.dataset.rqChip || '';
          reviewPage = 1;
          renderReviewView();
        }));
      }

      const defaultSort = queueMode === 'archive' ? 'newest' : 'oldest';
      const hasFilter = Boolean(filterKind || filterWho || filterMonth || filterTiming || reviewQuery || reviewSort !== defaultSort);
      $('#rq-reset', v)?.classList.toggle('hidden', !hasFilter);

      const filtered = source.filter(it => {
        if (filterKind && it.kind !== filterKind) return false;
        if (filterWho && it.who?.id !== filterWho) return false;
        if (filterMonth && it.monthKey !== filterMonth) return false;
        if (filterTiming === 'late' && !(it.late || it.missed)) return false;
        if (filterTiming === 'ontime' && (it.late || it.missed)) return false;
        if (reviewQuery) {
          const hay = `${nameOf(it.who)} ${it.who?.email || ''} ${it.title || ''} ${it.sub || ''} ${it.kindLabel || ''}`.toLowerCase();
          if (!hay.includes(reviewQuery)) return false;
        }
        return true;
      }).sort((a, b) => {
        if (reviewSort === 'newest') return String(b.ts || '').localeCompare(String(a.ts || ''));
        if (reviewSort === 'score_desc') return (b.score ?? -1) - (a.score ?? -1);
        if (reviewSort === 'score_asc') return (a.score ?? 999) - (b.score ?? 999);
        return String(a.ts || '').localeCompare(String(b.ts || ''));
      });

      const pg = window.DS.paginate(filtered, reviewPage, 10, 'adm-review');
      const heading = $('#rq-heading', v);
      if (heading) {
        heading.textContent = queueMode === 'archive'
          ? `${filtered.length} reviewed record${filtered.length === 1 ? '' : 's'} in archive`
          : `${filtered.length} item${filtered.length === 1 ? '' : 's'} ${hasFilter ? 'matching filter' : 'waiting'}`;
      }
      const pgTag = $('#rq-pg-tag', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;

      const body = $('#rq-table-body', v);
      if (!body) return;
      body.innerHTML = pg.items.length ? `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Type</th>
                  <th>Subject / Date</th>
                  <th>Summary</th>
                  <th>Timing</th>
                  ${queueMode === 'archive' ? '<th>Outcome / Score</th>' : ''}
                  <th>Submitted</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pg.items.map(it => {
                  const whoName = nameOf(it.who);
                  const initials = window.DS.getInitials(whoName);
                  return `
                    <tr>
                      <td>
                        <div class="cell-user">
                          <div class="cell-avatar">${esc(initials)}</div>
                          <div class="cell-stack">
                            <span class="cell-primary">${esc(whoName)}</span>
                            <span class="cell-secondary">${esc(it.who?.email || '—')}</span>
                          </div>
                        </div>
                      </td>
                      <td class="col-nowrap">
                        <span class="tag ${it.kind === 'daily' ? 'brand' : 'muted-tag'}">${esc(it.kindLabel)}</span>
                      </td>
                      <td class="col-nowrap"><span class="cell-primary">${esc(it.title)}</span></td>
                      <td><div class="cell-snippet" title="${esc(it.sub || '')}">${esc(it.sub || '—')}</div></td>
                      <td class="col-nowrap">
                        ${it.missed
                          ? '<span class="tag alert">Missed (0)</span>'
                          : it.lateCustom
                            ? `<span class="tag alert">${esc(it.lateCustom)}</span>`
                            : it.late
                              ? `<span class="tag alert">Late by ${lateBy(it.lateMin)}</span>`
                              : '<span class="tag ok">On time</span>'}
                      </td>
                      ${queueMode === 'archive' ? `
                        <td class="col-nowrap">
                          <div class="cell-tags">
                            ${statusTag(it.status)}
                            ${it.score != null ? `<span class="tag ok"><b>${it.score}/100</b></span>` : ''}
                          </div>
                        </td>
                      ` : ''}
                      <td class="col-nowrap"><span class="cell-secondary">${fmtDT(it.ts)}</span></td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          <button type="button" class="btn ${queueMode === 'archive' ? '' : 'accent'} sm" data-open="${it.kind}:${it.id}">${queueMode === 'archive' ? 'Inspect' : 'Open & score'}</button>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${pg.renderBar('adm-review')}
        </div>
      ` : emptyState(
        hasFilter ? 'No matching records' : (queueMode === 'archive' ? 'No archived reviews yet' : 'Nothing waiting for review'),
        hasFilter ? 'Try clearing or adjusting your search, member, month, or type filters.' : (queueMode === 'archive' ? 'Reviewed daily reports, meeting reports, and weekly ideas appear here.' : 'Every pending submission has been handled. Switch to Reviewed archive above to browse past records.'),
        hasFilter ? '<button type="button" class="btn sm" id="rq-clear-filters">Clear filters</button>' : ''
      );

      $$('[data-open]', body).forEach(b => b.addEventListener('click', () => {
        const [kind, id] = b.dataset.open.split(':');
        openReview(kind, id);
      }));
      $('#rq-clear-filters', body)?.addEventListener('click', () => $('#rq-reset', v)?.click());
      window.DS.bindPagination(body, (p) => { reviewPage = p; renderReviewView(); });
    }

    $$('[data-rq-mode]', v).forEach(btn => btn.addEventListener('click', () => {
      queueMode = btn.dataset.rqMode;
      $$('[data-rq-mode]', v).forEach(c => c.classList.toggle('active', c === btn));
      reviewSort = queueMode === 'archive' ? 'newest' : 'oldest';
      if ($('#rq-sort', v)) $('#rq-sort', v).value = reviewSort;
      reviewPage = 1;
      renderReviewView();
    }));
    $('#rq-q', v)?.addEventListener('input', (e) => { reviewQuery = e.target.value.toLowerCase().trim(); reviewPage = 1; renderReviewView(); });
    $('#rq-who', v)?.addEventListener('change', (e) => { filterWho = e.target.value; reviewPage = 1; renderReviewView(); });
    $('#rq-month', v)?.addEventListener('change', (e) => { filterMonth = e.target.value; reviewPage = 1; renderReviewView(); });
    $('#rq-timing', v)?.addEventListener('change', (e) => { filterTiming = e.target.value; reviewPage = 1; renderReviewView(); });
    $('#rq-sort', v)?.addEventListener('change', (e) => { reviewSort = e.target.value; reviewPage = 1; renderReviewView(); });
    $('#rq-reset', v)?.addEventListener('click', () => {
      filterKind = ''; filterWho = ''; filterMonth = ''; filterTiming = ''; reviewQuery = '';
      reviewSort = queueMode === 'archive' ? 'newest' : 'oldest';
      reviewPage = 1;
      if ($('#rq-q', v)) $('#rq-q', v).value = '';
      if ($('#rq-who', v)) $('#rq-who', v).value = '';
      if ($('#rq-month', v)) $('#rq-month', v).value = '';
      if ($('#rq-timing', v)) $('#rq-timing', v).value = '';
      if ($('#rq-sort', v)) $('#rq-sort', v).value = reviewSort;
      renderReviewView();
    });

    renderReviewView();
  };

  /* ── REVIEW & SCORE modal ── */
  function openShell(spec) {
    const { html, bind } = reviewShell(spec);
    window.DS.modal.open(html, { wide: true });
    setTimeout(bind, 0);
  }

  async function openReview(kind, id) {
    const people = await loadPeople();
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const { esc: E } = window.DS;

    if (kind === 'daily') {
      const { data: r } = await sb.from('daily_reports').select('*').eq('id', id).single();
      if (!r) return toast('Report not found.', true);
      const who = pmap[r.user_id];
      const mine = r.user_id === S.user.id;
      openShell({
        title: 'Daily report — ' + fmtD(r.report_date),
        meta: `${E(nameOf(who))} · submitted ${fmtDT(r.submitted_at)}`,
        lateFlag: r.is_late ? lateBy(r.late_minutes) : '',
        missed: r.missed_report,
        body: `
          <dl class="kv">
            <dt>What I did yesterday</dt><dd>${window.DS.renderRichText(r.did_yesterday || '—')}</dd>
            <dt>What I will do today</dt><dd>${window.DS.renderRichText(r.doing_today || '—')}</dd>
            <dt>Blockers</dt><dd>${r.blockers ? window.DS.renderRichText(r.blockers) : '<span class="muted">None</span>'}</dd>
            <dt>Evidence</dt><dd>${r.evidence_url ? `<a href="${E(r.evidence_url)}" target="_blank" rel="noopener">Open link ↗</a>` : '<span class="muted">None</span>'}</dd>
            <dt>Submission time</dt><dd>${fmtDT(r.submitted_at)}</dd>
          </dl>`,
        score: r.score, note: r.review_note || '',
        disabled: mine,
        disabledNote: mine ? 'You cannot score your own submission.' : '',
        saveLabel: r.status === 'Approved' ? 'Update score & feedback' : 'Approve and save score',
        onSave: async (score, note) => {
          const { error } = await sb.from('daily_reports').update({
            status: 'Approved', score, review_note: note || null,
            reviewed_by: S.user.id, reviewed_at: new Date().toISOString(),
            edited_by_admin: r.missed_report ? true : r.edited_by_admin,
          }).eq('id', id);
          if (error) return toast(error.message, true);
          await audit('daily_report_approve', 'daily_reports:' + id, r.score, score);
          await notifyUser(r.user_id, 'score', 'Daily report approved', `Score ${score}/100 for ${fmtD(r.report_date)}.`, 'scores');
          toast('Approved and scored.');
          window.DS.modal.close(); window.DS.navigate('review');
        },
        onReject: async (note) => {
          const { error } = await sb.from('daily_reports').update({
            status: 'Rejected', review_note: note || 'Please resubmit.',
            reviewed_by: S.user.id, reviewed_at: new Date().toISOString(),
          }).eq('id', id);
          if (error) return toast(error.message, true);
          await audit('daily_report_reject', 'daily_reports:' + id, null, note);
          await notifyUser(r.user_id, 'report_rejected', 'Daily report needs resubmission', note || 'Please resubmit your daily report.', 'report');
          toast('Rejected — member asked to resubmit.', true);
          window.DS.modal.close(); window.DS.navigate('review');
        },
        onDelete: async () => {
          const { error } = await sb.from('daily_reports').delete().eq('id', id);
          if (error) return toast(error.message, true);
          await audit('daily_report_delete', 'daily_reports:' + id);
          await notifyUser(r.user_id, 'report_deleted', 'Daily report removed by admin', `Your daily report for ${fmtD(r.report_date)} was removed by an administrator.`, 'report');
          toast('✓ Report deleted');
          window.DS.modal.close(); window.DS.navigate('review');
        },
      });
      return;
    }

    if (kind === 'feedback') {
      const { data: f } = await sb.from('weekly_feedback').select('*').eq('id', id).single();
      if (!f) return toast('Submission not found.', true);
      const who = pmap[f.user_id];
      openShell({
        title: (f.type === 'idea' ? 'Idea' : 'Problem') + (f.title ? ' — ' + f.title : ''),
        meta: `${E(nameOf(who))} · ${f.section || 'No section'} · submitted ${fmtDT(f.created_at)}`,
        body: `
          <dl class="kv">
            <dt>Section</dt><dd>${E(f.section || '—')}</dd>
            <dt>Description</dt><dd>${window.DS.renderRichText(f.content || '—')}</dd>
            ${f.severity ? `<dt>Severity</dt><dd>${E(f.severity)}</dd>` : ''}
            <dt>Submitted</dt><dd>${fmtDT(f.created_at)}</dd>
          </dl>
          <div class="field" style="margin-top:16px"><label class="label" for="rv-fb-status">Decision</label>
            <select class="input" id="rv-fb-status">${FB_STATUS.map(s => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>`,
        score: f.score, note: f.admin_note || '',
        extra: 'feedback',
        saveLabel: 'Save decision',
        onSave: async (score, note) => {
          const st = $('#rv-fb-status').value;
          const { error } = await sb.from('weekly_feedback').update({
            status: st, admin_note: note || null, score: score == null ? null : score,
            reviewed_by: S.user.id, reviewed_at: new Date().toISOString(),
          }).eq('id', id);
          if (error) return toast(error.message, true);
          await audit('weekly_feedback_review', 'weekly_feedback:' + id, f.status, st);
          await notifyUser(f.user_id, 'feedback_status', `${f.type === 'idea' ? 'Idea' : 'Problem'} ${st.toLowerCase()}`, note || null, 'ideas');
          toast('Decision saved.');
          window.DS.modal.close(); window.DS.navigate('review');
        },
        onReject: async (note) => {
          const { error } = await sb.from('weekly_feedback').update({
            status: 'Rejected', admin_note: note || 'Rejected.', reviewed_by: S.user.id, reviewed_at: new Date().toISOString(),
          }).eq('id', id);
          if (error) return toast(error.message, true);
          await audit('weekly_feedback_reject', 'weekly_feedback:' + id, f.status, 'Rejected');
          await notifyUser(f.user_id, 'feedback_status', 'Idea rejected', note || null, 'ideas');
          toast('Rejected.', true);
          window.DS.modal.close(); window.DS.navigate('review');
        },
      });
      return;
    }

    if (kind === 'meeting') {
      let meetingId = null, userId = null;
      if (String(id).includes('~')) {
        [meetingId, userId] = String(id).split('~');
      } else {
        const { data: singleA } = await sb.from('meeting_attendance').select('*').eq('id', id).maybeSingle();
        meetingId = singleA?.meeting_id;
        userId = singleA?.user_id;
      }
      if (!meetingId || !userId) return toast('Meeting report not found.', true);
      const [mergedList, { data: rawM }] = await Promise.all([
        window.DS.loadMergedMeetingReports([meetingId]),
        sb.from('meetings').select('*').eq('id', meetingId).maybeSingle(),
      ]);
      const a = mergedList.find(x => x.user_id === userId);
      if (!a) return toast('Meeting report not found.', true);
      const m = window.DS.meeting(rawM);
      const ph = window.DS.meetingPhase(m);
      const st = (a.attended && a.clock_in) ? window.DS.calcClockStats(a.clock_in, a.clock_out, ph.schedStartHHMM) : null;
      const who = pmap[a.user_id];
      const mine = a.user_id === S.user.id;

      openShell({
        title: 'Post-meeting report — ' + (m?.title || 'Meeting'),
        meta: `${E(nameOf(who))} · Scheduled ${ph.schedStartHHMM} – ${ph.schedEndHHMM} (${fmtD((m?.starts_at || '').slice(0, 10))})`,
        disabled: mine,
        disabledNote: mine ? 'You cannot score your own meeting report.' : '',
        body: `<dl class="kv">
            <dt>Attendance</dt><dd>${a.attended ? '<span class="tag ok">Attended</span>' : '<span class="tag alert">Absent</span>'}</dd>
            ${a.attended ? `
              <dt>Clock-in (Entered)</dt><dd><b>${E(a.clock_in || '—')}</b> ${st?.punctuality ? `<span class="tag ${st.isLateEntry ? 'alert' : 'ok'}" style="margin-left:6px">${E(st.punctuality)}</span>` : ''}</dd>
              <dt>Clock-out (Left)</dt><dd><b>${E(a.clock_out || '—')}</b>${st?.durText ? ` · Total time: <b>${E(st.durText)}</b>` : ''}</dd>
              <dt>Stayed till close</dt><dd>${a.stayed_till_close === false ? '<span class="tag alert">No — left early</span>' : '<span class="tag ok">Yes — stayed until close</span>'}</dd>
              <dt>What they understood</dt><dd>${window.DS.renderRichText(a.understanding || a.rawNote || '—')}</dd>
              <dt>Contribution &amp; actions</dt><dd>${window.DS.renderRichText(a.contribution || '—')}</dd>
              ${a.feedback ? `<dt>Questions / feedback</dt><dd>${window.DS.renderRichText(a.feedback)}</dd>` : ''}
            ` : `
              <dt>Absence reason</dt><dd>${window.DS.renderRichText(a.absence_reason || a.rawNote || '—')}</dd>
            `}
          </dl>`,
        score: a.score ?? null,
        note: a.review_note || '',
        saveLabel: 'Approve and save score',
        onSave: async (score, note) => {
          const { error } = await sb.from('meeting_attendance').upsert({
            meeting_id: meetingId,
            user_id: userId,
            attended: a.attended,
            note: a.rawNote || window.DS.formatMeetingReportNote(a),
            scored: true,
            score,
            review_note: note || null,
            reviewed_by: S.user.id,
            reviewed_at: new Date().toISOString(),
          }, { onConflict: 'meeting_id,user_id' });
          if (error) return toast(error.message, true);
          await audit('meeting_report_approve', `meeting_attendance:${meetingId}:${userId}`, null, score);
          await notifyUser(a.user_id, 'score', `Meeting report scored: ${m?.title || 'Meeting'}`, `Score ${score}/100${note ? ' — ' + note : ''}`, 'meetings');
          toast('✓ Meeting report approved and scored.');
          window.DS.modal.close();
          window.DS.navigate(S.route === 'meetings' ? 'meetings' : 'review');
        },
        onReject: async (note) => {
          const { error } = await sb.from('meeting_attendance').upsert({
            meeting_id: meetingId,
            user_id: userId,
            attended: a.attended,
            note: a.rawNote || window.DS.formatMeetingReportNote(a),
            scored: true,
            score: null,
            review_note: note || 'Please update and resubmit your meeting report.',
            reviewed_by: S.user.id,
            reviewed_at: new Date().toISOString(),
          }, { onConflict: 'meeting_id,user_id' });
          if (error) return toast(error.message, true);
          await audit('meeting_report_reject', `meeting_attendance:${meetingId}:${userId}`, null, note);
          await notifyUser(a.user_id, 'report_rejected', `Meeting report needs revision: ${m?.title || 'Meeting'}`, note || null, 'meetings');
          toast('Asked member to revise meeting report.', true);
          window.DS.modal.close();
          window.DS.navigate(S.route === 'meetings' ? 'meetings' : 'review');
        },
      });
    }
  }

  function reviewShell(o) {
    const { esc: E } = window.DS;
    const html = `
      <div class="modal-head">
        <div style="min-width:0;flex:1">
          <h2 style="margin:0 0 4px;font-size:18px;line-height:1.25">${E(o.title)}</h2>
          <p class="muted small" style="margin:0">${o.meta || ''}</p>
        </div>
        <button type="button" class="btn sm ghost" id="rv-close" aria-label="Close review modal" style="padding:4px 8px;font-size:16px;line-height:1;flex-shrink:0">✕</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
        ${o.lateFlag ? `<span class="tag alert">Late by ${E(o.lateFlag)}</span>` : ''}
        ${o.missed ? '<span class="tag alert">Missed report — recorded 0</span>' : ''}
        ${o.score != null ? `<span class="tag ok">Scored ${o.score}/100</span>` : '<span class="tag muted-tag">Not scored yet</span>'}
      </div>
      <div style="margin-bottom:16px">${o.body}</div>
      ${o.disabled ? `<div class="error-box" style="margin-bottom:14px">${E(o.disabledNote || 'This item cannot be scored.')}</div>` : `
      <div class="field">
        <label class="label" for="rv-score">Score (0–100)</label>
        <input class="input" id="rv-score" type="number" min="0" max="100" step="1" inputmode="numeric"
               placeholder="Enter a score" ${o.disabled ? 'disabled' : ''}>
        <div class="form-error" id="rv-score-err" role="alert" aria-live="polite"></div>
      </div>
      <div class="field">
        <label class="label" for="rv-note">Note ${o.extra === 'feedback' ? '(reason if rejected)' : '(optional)'}</label>
        <textarea class="input" id="rv-note" placeholder="What stood out, or what needs another pass.">${E(o.note || '')}</textarea>
      </div>
      <div class="review-actions">
        <button class="btn accent" id="rv-save" type="button">${E(o.saveLabel || 'Approve and save score')}</button>
        <button class="btn alert" id="rv-reject" type="button">Reject and ask to resubmit</button>
      </div>
      ${o.onDelete ? `<button class="btn ghost alert sm" style="width:100%;margin-top:12px" id="rv-del" type="button">Delete submission permanently</button>` : ''}
      <p class="tiny muted" style="margin-top:12px">The system never suggests a score — you decide. Late submissions are shown with their exact time and are not penalised automatically.</p>`}`;

    const bind = () => {
      $('#rv-close')?.addEventListener('click', window.DS.modal.close);
      const save = $('#rv-save'), rej = $('#rv-reject'), sc = $('#rv-score'), nt = $('#rv-note'), del = $('#rv-del');
      if (!save) return;
      save.addEventListener('click', async () => {
        const err = $('#rv-score-err');
        err.classList.remove('show');
        const raw = (sc.value || '').trim();
        if (raw === '') { err.textContent = 'Enter a score between 0 and 100.'; err.classList.add('show'); sc.focus(); return; }
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 100) { err.textContent = 'Score must be between 0 and 100.'; err.classList.add('show'); sc.focus(); return; }
        save.disabled = true;
        try { await o.onSave(Math.round(n), (nt.value || '').trim()); }
        catch (e) { err.textContent = e.message || 'Could not save.'; err.classList.add('show'); save.disabled = false; }
      });
      rej?.addEventListener('click', async () => {
        const note = (nt?.value || '').trim();
        if (!note) { nt.focus(); toast('Add a short reason so the member knows what to fix.', true); return; }
        rej.disabled = true;
        try { await o.onReject(note); } catch (e) { toast(e.message || 'Could not reject.', true); rej.disabled = false; }
      });
      del?.addEventListener('click', async () => {
        const ok = await window.DS.confirmModal({
          title: 'Delete submission',
          message: 'Are you sure you want to permanently delete this submission? This cannot be undone.',
          confirmLabel: 'Delete permanently',
          isAlert: true,
        });
        if (!ok) return;
        del.disabled = true;
        try { await o.onDelete(); }
        catch (e) { toast(e.message || 'Could not delete.', true); del.disabled = false; }
      });
    };
    return { html, bind };
  }

  /* ============================================================
     USERS (FULL CRUD: Create, Read, Update/Edit, Delete)
     ============================================================ */
  window.DS.registerRoute('users', {
    title: 'Users',
    sub: 'Manage team directory, unit assignments, permissions, and account lifecycle',
    action: () => `<button class="btn accent" type="button" id="hdr-add-user-btn">${IC.userPlus}<span>Add user</span></button>`,
    render: async (v) => { await window.renderUsersAdmin(v); },
  });

  window.renderUsersAdmin = async function (v) {
    const [people, units, umRes, positions] = await Promise.all([
      loadPeople(),
      loadUnits(),
      sb.from('unit_members').select('*'),
      loadPositions(),
    ]);
    const um = umRes.data || [];
    const unitMap = Object.fromEntries(units.map(u => [u.id, u.name]));
    const posMap = Object.fromEntries((positions || []).map(p => [p.id, p.title]));

    let userPage = 1;
    let userQuery = '';
    let userFilter = '';
    let unitFilter = '';
    let userSort = 'name';

    const activeCount = people.filter(p => p.active !== false).length;
    const adminCount = people.filter(p => p.access_level === 'Admin').length;
    const assignedUserIds = new Set(um.map(m => m.user_id));
    const assignedCount = people.filter(p => assignedUserIds.has(p.id)).length;

    v.innerHTML = `
      <div class="stat-grid">
        <div class="stat accent"><div class="num">${people.length}</div><div class="cap">Total users</div></div>
        <div class="stat ok"><div class="num">${activeCount}</div><div class="cap">Active accounts</div></div>
        <div class="stat"><div class="num">${adminCount}</div><div class="cap">Administrators</div></div>
        <div class="stat"><div class="num">${assignedCount}<span class="muted" style="font-size:16px">/${people.length}</span></div><div class="cap">Assigned to units</div></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Team directory</h3>
            <p class="small muted" id="users-count-sub" style="margin-top:2px">${people.length} user${people.length === 1 ? '' : 's'} registered in workspace</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="tag muted-tag" id="users-pg-tag">Page 1 of 1</span>
            <button type="button" class="btn primary sm" id="card-add-user-btn">+ New user</button>
          </div>
        </div>

        <div class="rq-toolbar">
          <div class="filter-chips" role="tablist" aria-label="Filter team members">
            <button type="button" class="filter-chip active" data-uf-chip=""><span>All</span><span class="chip-count">${people.length}</span></button>
            <button type="button" class="filter-chip" data-uf-chip="Admin"><span>Admins</span><span class="chip-count">${adminCount}</span></button>
            <button type="button" class="filter-chip" data-uf-chip="Member"><span>Members</span><span class="chip-count">${people.filter(p => p.access_level !== 'Admin' && p.active !== false).length}</span></button>
            <button type="button" class="filter-chip" data-uf-chip="inactive"><span>Deactivated</span><span class="chip-count">${people.filter(p => p.active === false).length}</span></button>
          </div>
        </div>

        <div class="record-filters">
          <input type="search" class="input rf-search" id="u-q" placeholder="Search name, email, phone, role…" aria-label="Search users">
          <select class="input rf-select" id="u-unit-filter" aria-label="Filter by unit">
            <option value="">All units</option>
            ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
            <option value="__unassigned__">Unassigned</option>
          </select>
          <select class="input rf-select" id="u-sort" aria-label="Sort users">
            <option value="name">Sort: Name A–Z</option>
            <option value="newest">Sort: Newest joined</option>
            <option value="oldest">Sort: Oldest joined</option>
          </select>
          <button type="button" class="btn sm ghost rf-reset hidden" id="u-reset">Reset</button>
        </div>

        <div id="users-list-body"></div>
      </div>
    `;

    // ── CREATE USER MODAL ──
    const openCreateUserModal = () => {
      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">Create &amp; invite user</h2>
            <p class="muted small" style="margin:0">Provision a pre-confirmed workspace account with temporary credentials and unit placement.</p>
          </div>
          <button type="button" class="btn sm ghost" id="nu-close-x" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="nu-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 16px">
            <div class="field">
              <label class="label" for="nu-name">Full name *</label>
              <input class="input" id="nu-name" required placeholder="e.g. Alex Johnson">
            </div>
            <div class="field">
              <label class="label" for="nu-email">Work email *</label>
              <input class="input" id="nu-email" type="email" required placeholder="alex@company.com">
            </div>
            <div class="field">
              <label class="label" for="nu-phone">Phone number</label>
              <input class="input" id="nu-phone" type="tel" placeholder="+234 800 000 0000">
            </div>
            <div class="field">
              <div class="pw-label-row">
                <label class="label" for="nu-pass" style="margin-bottom:0">Temporary password *</label>
                <div class="pw-label-actions">
                  <button type="button" class="btn ghost sm" id="nu-gen-pw" style="min-height:auto;padding:2px 8px;font-size:11px;color:var(--brand-ink)">Generate</button>
                  <button type="button" class="btn ghost sm" id="nu-toggle-pw" style="min-height:auto;padding:2px 8px;font-size:11px">Hide</button>
                </div>
              </div>
              <input class="input" id="nu-pass" type="text" required minlength="6" value="${esc(window.DS.generateTempPassword())}" placeholder="At least 6 characters">
            </div>
            <div class="field">
              <label class="label" for="nu-role">Access level</label>
              <select class="input" id="nu-role">
                <option value="Member">Member</option>
                <option value="Admin">Admin</option>
              </select>
            </div>
            <div class="field">
              <label class="label" for="nu-unit">Assign to unit</label>
              <select class="input" id="nu-unit">
                <option value="">None yet</option>
                ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field">
            <label class="label" for="nu-position">Job title / role in unit</label>
            <input class="input" id="nu-position" placeholder="e.g. Software Engineer, Growth Lead, Operations Coordinator">
          </div>
          <div class="error-box hidden" id="nu-error" style="margin-bottom:14px" role="alert" aria-live="polite"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="nu-cancel-btn">Cancel</button>
            <button class="btn accent" id="nu-submit-btn" type="submit">Create &amp; invite user</button>
          </div>
          <p class="tiny muted" style="margin-top:10px">The user signs in with the temporary password and is prompted to choose a personal password on first sign-in.</p>
        </form>
      `, { wide: true });

      $('#nu-close-x')?.addEventListener('click', window.DS.modal.close);
      $('#nu-cancel-btn')?.addEventListener('click', window.DS.modal.close);
      $('#nu-gen-pw')?.addEventListener('click', () => {
        const inp = $('#nu-pass');
        if (inp) {
          inp.value = window.DS.generateTempPassword();
          inp.type = 'text';
          const tog = $('#nu-toggle-pw');
          if (tog) tog.textContent = 'Hide';
        }
      });
      $('#nu-toggle-pw')?.addEventListener('click', () => {
        const inp = $('#nu-pass');
        const tog = $('#nu-toggle-pw');
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        if (tog) tog.textContent = show ? 'Hide' : 'Show';
      });

      $('#nu-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#nu-error');
        const submitBtn = $('#nu-submit-btn');
        err.classList.add('hidden'); err.classList.remove('show');

        const full_name = $('#nu-name').value.trim();
        const email = $('#nu-email').value.trim();
        const phone = $('#nu-phone').value.trim() || null;
        const password = $('#nu-pass').value;
        const access_level = $('#nu-role').value;
        const unit_id = $('#nu-unit').value || null;
        const position_title = ($('#nu-position').value || '').trim() || null;

        if (!full_name || !email || !password) {
          err.textContent = 'Full name, work email, and temporary password are required.';
          err.classList.remove('hidden'); err.classList.add('show');
          return;
        }
        if (password.length < 6) {
          err.textContent = 'Temporary password must be at least 6 characters.';
          err.classList.remove('hidden'); err.classList.add('show');
          return;
        }

        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Creating account…'; }
        const res = await fetch(EDGE_USER_FN, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (S.session?.access_token || '') },
          body: JSON.stringify({
            action: 'create',
            email, password, full_name, phone,
            role: position_title || access_level,
            access_level,
            unit_id,
            position_title,
          }),
        });
        let body = {};
        try { body = await res.json(); } catch {}
        if (!res.ok) {
          err.textContent = body.error || 'Could not create the user account.';
          err.classList.remove('hidden'); err.classList.add('show');
          if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create & invite user'; }
          return;
        }

        const newId = body.user?.id;
        if (newId) {
          await sb.from('profiles').update({
            full_name,
            phone,
            role: position_title || access_level,
            access_level,
            must_change_password: true,
            active: true,
            status: 'active',
          }).eq('id', newId);

          if (unit_id) {
            const posId = await ensurePositionId(position_title);
            await sb.from('unit_members').upsert({
              user_id: newId,
              unit_id,
              position_id: posId,
            }, { onConflict: 'user_id,unit_id' });
          }
          await audit('user_created', 'profiles:' + newId, null, email);
        }

        const assignedUnitObj = units.find(u => u.id === unit_id);
        const inviteMsg = `Welcome to Nodaar Team Hub!\nSign in URL: ${window.location.origin}\nEmail: ${email}\nTemporary password: ${password}\n(You will be prompted to set a new password on first login.)`;
        window.DS.modal.open(`
          <div class="modal-head">
            <div>
              <h2 style="margin:0 0 4px">User account ready</h2>
              <p class="muted small" style="margin:0">Share these temporary credentials with ${esc(full_name)}.</p>
            </div>
            <button type="button" class="btn sm ghost" id="inv-done-x" aria-label="Close" style="padding:4px 8px">✕</button>
          </div>
          <div class="details-sheet">
            <div class="details-row"><div class="details-label">Full name</div><div class="details-val">${esc(full_name)}</div></div>
            <div class="details-row"><div class="details-label">Work email</div><div class="details-val">${esc(email)}</div></div>
            ${phone ? `<div class="details-row"><div class="details-label">Phone</div><div class="details-val">${esc(phone)}</div></div>` : ''}
            <div class="details-row"><div class="details-label">Access level</div><div class="details-val"><span class="tag brand">${esc(access_level)}</span></div></div>
            <div class="details-row"><div class="details-label">Assigned unit</div><div class="details-val">${assignedUnitObj ? esc(unitOptionLabel(assignedUnitObj)) : '<span class="muted">None assigned</span>'}</div></div>
            ${position_title ? `<div class="details-row"><div class="details-label">Role / title</div><div class="details-val">${esc(position_title)}</div></div>` : ''}
            <div class="details-row"><div class="details-label">Temp password</div><div class="details-val"><code style="font-size:14px;font-weight:800;background:var(--brand-50);color:var(--brand-ink);padding:3px 10px;border-radius:6px;border:1px solid var(--brand-200)">${esc(password)}</code></div></div>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" id="inv-done-btn">Done</button>
            <button type="button" class="btn accent" id="inv-copy-btn">Copy invite credentials</button>
          </div>
        `);
        const closeAndReload = () => { window.DS.modal.close(); window.DS.navigate('users'); };
        $('#inv-done-x')?.addEventListener('click', closeAndReload);
        $('#inv-done-btn')?.addEventListener('click', closeAndReload);
        $('#inv-copy-btn')?.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(inviteMsg);
            toast('✓ Invite credentials copied to clipboard.');
          } catch {
            toast('Copy the temporary password above before closing.');
          }
        });
      });
    };

    // ── UPDATE / EDIT USER DETAILS MODAL ──
    const openEditUserModal = (userId) => {
      const p = people.find(x => x.id === userId);
      if (!p) return;
      const isSelf = p.id === S.user.id;
      const myMemberships = um.filter(m => m.user_id === p.id);
      const myUnitIds = new Set(myMemberships.map(m => m.unit_id));
      const firstPosId = myMemberships.find(m => m.position_id)?.position_id;
      const currentRoleTitle = (firstPosId && posMap[firstPosId])
        || (p.role && !['Member', 'Admin'].includes(p.role) ? p.role : '');

      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">Edit user details</h2>
            <p class="muted small" style="margin:0">Update profile information, unit placements, role title, and workspace permissions for <b>${esc(nameOf(p))}</b>.</p>
          </div>
          <button type="button" class="btn sm ghost" id="eu-usr-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="eu-usr-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 16px">
            <div class="field">
              <label class="label" for="eu-usr-name">Full name *</label>
              <input class="input" id="eu-usr-name" required value="${esc(p.full_name || '')}" placeholder="Full name">
            </div>
            <div class="field">
              <label class="label" for="eu-usr-email">Work email *</label>
              <input class="input" id="eu-usr-email" type="email" required value="${esc(p.email || '')}" placeholder="user@company.com">
            </div>
            <div class="field">
              <label class="label" for="eu-usr-phone">Phone number</label>
              <input class="input" id="eu-usr-phone" type="tel" value="${esc(p.phone || '')}" placeholder="+234 800 000 0000">
            </div>
            <div class="field">
              <label class="label" for="eu-usr-job">Job title / unit role</label>
              <input class="input" id="eu-usr-job" list="eu-pos-datalist" value="${esc(currentRoleTitle)}" placeholder="e.g. Lead Engineer, Growth Analyst">
              <datalist id="eu-pos-datalist">
                ${positions.map(pos => `<option value="${esc(pos.title)}"></option>`).join('')}
              </datalist>
            </div>
            <div class="field">
              <label class="label" for="eu-usr-access">Access level</label>
              <select class="input" id="eu-usr-access" ${isSelf ? 'disabled' : ''}>
                <option value="Member" ${p.access_level !== 'Admin' ? 'selected' : ''}>Member</option>
                <option value="Admin" ${p.access_level === 'Admin' ? 'selected' : ''}>Admin</option>
              </select>
            </div>
            <div class="field">
              <label class="label" for="eu-usr-status">Account status</label>
              <select class="input" id="eu-usr-status" ${isSelf ? 'disabled' : ''}>
                <option value="active" ${p.active !== false ? 'selected' : ''}>Active</option>
                <option value="inactive" ${p.active === false ? 'selected' : ''}>Deactivated</option>
              </select>
            </div>
          </div>

          <div class="field">
            <label class="label">Assigned units (select one or more)</label>
            <div class="checklist" style="max-height:200px">
              ${units.map(u => `
                <label>
                  <input type="checkbox" data-eu-unit="${u.id}" ${myUnitIds.has(u.id) ? 'checked' : ''}>
                  <span style="display:flex;flex-direction:column;min-width:0">
                    <span style="font-size:13.5px;font-weight:700;color:var(--ink)">${esc(unitOptionLabel(u))}</span>
                    ${u.description ? `<span class="tiny muted" style="line-height:1.35">${esc(u.description)}</span>` : ''}
                  </span>
                </label>
              `).join('')}
            </div>
          </div>

          <div class="field" style="margin-bottom:14px">
            <label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:13px;font-weight:600;color:var(--ink)">
              <input type="checkbox" id="eu-usr-forcepw" style="width:17px;height:17px;accent-color:var(--brand)" ${p.must_change_password ? 'checked' : ''}>
              <span>Require user to set a new password on next sign-in</span>
            </label>
          </div>

          ${isSelf ? `<p class="tiny muted" style="margin-bottom:12px">Note: Your own access level and active state are locked to prevent accidental self-lockout.</p>` : ''}
          <div class="error-box hidden" id="eu-usr-err" style="margin-bottom:14px" role="alert" aria-live="polite"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="eu-usr-cancel">Cancel</button>
            <button type="submit" class="btn primary" id="eu-usr-save">Save changes</button>
          </div>
        </form>
      `, { wide: true });

      $('#eu-usr-close')?.addEventListener('click', window.DS.modal.close);
      $('#eu-usr-cancel')?.addEventListener('click', window.DS.modal.close);
      $('#eu-usr-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = $('#eu-usr-err');
        const saveBtn = $('#eu-usr-save');
        errEl?.classList.add('hidden'); errEl?.classList.remove('show');

        const full_name = ($('#eu-usr-name')?.value || '').trim();
        const email = ($('#eu-usr-email')?.value || '').trim();
        const phone = ($('#eu-usr-phone')?.value || '').trim() || null;
        const jobTitle = ($('#eu-usr-job')?.value || '').trim();
        const access_level = isSelf ? p.access_level : ($('#eu-usr-access')?.value || 'Member');
        const isActive = isSelf ? true : ($('#eu-usr-status')?.value !== 'inactive');
        const must_change_password = Boolean($('#eu-usr-forcepw')?.checked);
        const pickedUnitIds = $$('input[data-eu-unit]:checked', $('#modal-box')).map(cb => cb.dataset.euUnit);

        if (!full_name || !email) {
          if (errEl) {
            errEl.textContent = 'Full name and work email are required.';
            errEl.classList.remove('hidden'); errEl.classList.add('show');
          }
          return;
        }

        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving changes…'; }

        try {
          // 1. If email changed, sync auth.users email via RPC or Edge Function when available
          if (email.toLowerCase() !== String(p.email || '').toLowerCase()) {
            const rpcRes = await sb.rpc('admin_update_user_email', { target_user_id: p.id, new_email: email });
            if (rpcRes.error) {
              try {
                await fetch(EDGE_USER_FN, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (S.session?.access_token || '') },
                  body: JSON.stringify({ action: 'update', user_id: p.id, email, full_name, phone, role: jobTitle || access_level, access_level, active: isActive, must_change_password }),
                });
              } catch {}
            }
          }

          // 2. Update profile row
          const profilePatch = {
            full_name,
            email,
            phone,
            role: jobTitle || access_level,
            access_level,
            active: isActive,
            status: isActive ? 'active' : 'inactive',
            must_change_password,
          };
          const { error: upErr } = await sb.from('profiles').update(profilePatch).eq('id', p.id);
          if (upErr) throw upErr;

          // 3. Sync unit memberships and unit position
          const posId = await ensurePositionId(jobTitle);
          const pickedSet = new Set(pickedUnitIds);
          const toDelete = myMemberships.filter(m => !pickedSet.has(m.unit_id)).map(m => m.id);
          if (toDelete.length) {
            await sb.from('unit_members').delete().in('id', toDelete);
          }
          if (pickedUnitIds.length) {
            const upsertRows = pickedUnitIds.map(uid => {
              const existingRow = myMemberships.find(m => m.unit_id === uid);
              return {
                user_id: p.id,
                unit_id: uid,
                position_id: jobTitle ? posId : (existingRow?.position_id || null),
              };
            });
            const { error: umErr } = await sb.from('unit_members').upsert(upsertRows, { onConflict: 'user_id,unit_id' });
            if (umErr) throw umErr;
          }

          if (isSelf) {
            S.profile = { ...S.profile, ...profilePatch };
            window.DS.renderNav?.();
          }

          await audit('user_updated', 'profiles:' + p.id, `${p.full_name} (${p.access_level})`, `${full_name} (${access_level})`);
          window.DS.modal.close();
          toast('✓ User details updated.');
          window.DS.navigate('users');
        } catch (err) {
          if (errEl) {
            errEl.textContent = err?.message || 'Could not update user details.';
            errEl.classList.remove('hidden'); errEl.classList.add('show');
          }
          if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save changes'; }
        }
      });
    };

    // ── DELETE USER ──
    const deleteUser = async (userId) => {
      const person = people.find(x => x.id === userId);
      if (!person) return;
      if (person.id === S.user.id) {
        return toast('You cannot delete your own active administrator account.', true);
      }
      if (person.access_level === 'Admin' && person.active !== false) {
        const otherActiveAdmins = people.filter(x => x.id !== person.id && x.access_level === 'Admin' && x.active !== false);
        if (!otherActiveAdmins.length) {
          return toast('Cannot delete the last remaining active administrator.', true);
        }
      }

      const ok = await window.DS.confirmModal({
        title: 'Delete user account',
        message: `Permanently delete ${nameOf(person)} (${person.email || 'no email'})? Their workspace access, unit placements, and user record will be removed. This action cannot be undone.`,
        confirmLabel: 'Delete user permanently',
        isAlert: true,
      });
      if (!ok) return;

      try {
        let deleted = false;

        // 1. Try SECURITY DEFINER RPC (deletes from auth.users + public.profiles cleanly)
        const rpcRes = await sb.rpc('admin_delete_user', { target_user_id: userId });
        if (!rpcRes.error && rpcRes.data === true) {
          deleted = true;
        }

        // 2. Try Edge Function delete action
        if (!deleted) {
          try {
            const ef = await fetch(EDGE_USER_FN, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (S.session?.access_token || '') },
              body: JSON.stringify({ action: 'delete', user_id: userId }),
            });
            if (ef.ok) {
              const efBody = await ef.json().catch(() => ({}));
              if (efBody.ok) deleted = true;
            }
          } catch {}
        }

        // 3. Direct relational cleanup + profiles delete
        if (!deleted) {
          await Promise.allSettled([
            sb.from('unit_members').delete().eq('user_id', userId),
            sb.from('task_assignees').delete().eq('user_id', userId),
            sb.from('channel_members').delete().eq('user_id', userId),
            sb.from('units').update({ lead_id: null }).eq('lead_id', userId),
            sb.from('tasks').update({ assignee_id: null }).eq('assignee_id', userId),
            sb.from('meetings').update({ organizer_id: null }).eq('organizer_id', userId),
            sb.from('okrs').update({ owner_id: null }).eq('owner_id', userId),
          ]);
          const { data: delRows, error: delErr } = await sb.from('profiles').delete().eq('id', userId).select('id');
          if (!delErr && delRows && delRows.length > 0) {
            deleted = true;
          }
        }

        // 4. Fallback archive/revoke if schema.v14 SQL has not yet been applied on Supabase
        if (!deleted) {
          const { error: archErr } = await sb.from('profiles').update({
            active: false,
            status: 'inactive',
            department: '__deleted__',
          }).eq('id', userId);
          if (archErr) throw archErr;
        }

        await audit('user_deleted', 'profiles:' + userId, `${nameOf(person)} <${person.email || ''}>`, null);
        toast(`✓ Deleted user ${nameOf(person)}.`);
        window.DS.navigate('users');
      } catch (err) {
        toast(err?.message || 'Could not delete user account.', true);
      }
    };

    // ── RESET PASSWORD ──
    const resetUserPassword = async (userId) => {
      const person = people.find(x => x.id === userId);
      const pw = await window.DS.promptModal({
        title: 'Reset temporary password',
        subtitle: person ? `User: ${nameOf(person)} (${person.email || ''})` : '',
        label: 'New temporary password',
        placeholder: 'At least 6 characters',
        type: 'text',
        defaultValue: window.DS.generateTempPassword(),
        minLength: 6,
        confirmLabel: 'Reset password',
      });
      if (!pw) return;

      let resetOk = false;
      const rpcRes = await sb.rpc('admin_reset_user_password', { target_user_id: userId, new_password: pw });
      if (!rpcRes.error && rpcRes.data === true) {
        resetOk = true;
      }

      if (!resetOk) {
        try {
          const ef = await fetch(EDGE_USER_FN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (S.session?.access_token || '') },
            body: JSON.stringify({ action: 'reset_password', user_id: userId, password: pw }),
          });
          if (ef.ok) {
            const efBody = await ef.json().catch(() => ({}));
            if (efBody.ok) resetOk = true;
          }
        } catch {}
      }

      if (!resetOk && sb.auth?.admin?.updateUserById) {
        const { error } = await sb.auth.admin.updateUserById(userId, { password: pw });
        if (!error) resetOk = true;
      }

      if (!resetOk) {
        return toast('Run supabase/schema.v14.units-and-users-crud.sql in Supabase SQL Editor to enable direct password resets.', true);
      }

      await sb.from('profiles').update({ must_change_password: true }).eq('id', userId);
      await audit('user_password_reset', 'profiles:' + userId);
      toast(`✓ Temporary password set: ${pw}`);
      window.DS.navigate('users');
    };

    const promoteUser = async (userId) => {
      const { error } = await sb.from('profiles').update({ access_level: 'Admin' }).eq('id', userId);
      if (error) return toast(error.message, true);
      await audit('user_promoted', 'profiles:' + userId, 'Member', 'Admin');
      toast('✓ Promoted to admin.');
      window.DS.navigate('users');
    };

    const demoteUser = async (userId) => {
      const { error } = await sb.from('profiles').update({ access_level: 'Member' }).eq('id', userId);
      if (error) return toast(error.message, true);
      await audit('user_demoted', 'profiles:' + userId, 'Admin', 'Member');
      toast('Changed to member.');
      window.DS.navigate('users');
    };

    const toggleUserActive = async (userId, isActive) => {
      const { error } = await sb.from('profiles').update({
        active: !isActive,
        status: !isActive ? 'active' : 'inactive',
      }).eq('id', userId);
      if (error) return toast(error.message, true);
      await audit(isActive ? 'user_deactivated' : 'user_reactivated', 'profiles:' + userId);
      toast(isActive ? '✓ Account deactivated.' : '✓ Account reactivated.');
      window.DS.navigate('users');
    };

    // ── VIEW USER DETAILS MODAL ──
    const openUserModal = (userId) => {
      const p = people.find(x => x.id === userId);
      if (!p) return;
      const isSelf = p.id === S.user.id;
      const myUnitsHtml = um.filter(u => u.user_id === p.id).map(u => {
        const un = unitMap[u.unit_id];
        const pos = posMap[u.position_id];
        if (!un) return null;
        return `<span class="tag">${esc(un)}${pos ? ` · <span class="muted">${esc(pos)}</span>` : ''}</span>`;
      }).filter(Boolean);

      const jobTitle = p.role && !['Member', 'Admin'].includes(p.role) ? p.role : (
        um.filter(u => u.user_id === p.id).map(u => posMap[u.position_id]).find(Boolean) || p.access_level || 'Member'
      );

      const badges = [
        `<span class="tag ${p.access_level === 'Admin' ? 'brand' : 'muted-tag'}">${esc(p.access_level || 'Member')}</span>`,
        p.active === false ? '<span class="tag alert">Deactivated</span>' : '<span class="tag ok">Active</span>',
        p.must_change_password ? '<span class="tag muted-tag">Temp password</span>' : '',
      ].filter(Boolean).join('');

      const actions = [
        { label: 'Edit details', className: 'primary', onClick: () => openEditUserModal(p.id) },
        { label: 'Reset password', onClick: () => resetUserPassword(p.id) },
        isSelf ? null : {
          label: p.active === false ? 'Reactivate' : 'Deactivate',
          onClick: () => toggleUserActive(p.id, p.active !== false),
        },
        isSelf ? null : {
          label: 'Delete user',
          className: 'alert',
          onClick: () => deleteUser(p.id),
        },
      ];

      window.DS.showDetailsModal({
        title: nameOf(p),
        subtitle: p.email || 'No email registered',
        avatarInitials: window.DS.getInitials(nameOf(p)),
        badgeHtml: badges,
        wide: true,
        rows: [
          { label: 'Full name', value: nameOf(p) },
          { label: 'Work email', value: p.email || '—' },
          { label: 'Phone number', value: p.phone || 'Not provided' },
          { label: 'Job title / role', value: jobTitle },
          { label: 'Access level', isHtml: true, value: `<span class="tag ${p.access_level === 'Admin' ? 'brand' : 'muted-tag'}">${esc(p.access_level || 'Member')}</span>` },
          { label: 'Assigned units', isHtml: true, value: myUnitsHtml.length ? myUnitsHtml.join(' ') : '<span class="muted">No unit assigned yet</span>' },
          { label: 'Account status', isHtml: true, value: p.active === false ? '<span class="tag alert">Deactivated</span>' : '<span class="tag ok">Active</span>' },
          { label: 'Password status', value: p.must_change_password ? 'Temporary password active (must change on sign-in)' : 'Personal password configured' },
          { label: 'Joined date', value: p.created_at ? fmtDT(p.created_at) : '—' },
          { label: 'User ID', value: p.id },
        ],
        actions,
      });
    };

    function renderUsersList() {
      const hasUFilter = Boolean(userQuery || userFilter || unitFilter || userSort !== 'name');
      $('#u-reset', v)?.classList.toggle('hidden', !hasUFilter);
      const filtered = people.filter(p => {
        const myUnitRecords = um.filter(u => u.user_id === p.id);
        const myUnitNames = myUnitRecords.map(u => unitMap[u.unit_id] || '').join(' ');
        const hay = `${p.full_name || ''} ${p.email || ''} ${p.phone || ''} ${p.role || ''} ${myUnitNames}`.toLowerCase();
        const matchQ = !userQuery || hay.includes(userQuery);
        const matchF = !userFilter
          || (userFilter === 'Admin' && p.access_level === 'Admin')
          || (userFilter === 'Member' && p.access_level !== 'Admin' && p.active !== false)
          || (userFilter === 'inactive' && p.active === false);
        const matchU = !unitFilter
          || (unitFilter === '__unassigned__' && myUnitRecords.length === 0)
          || myUnitRecords.some(m => m.unit_id === unitFilter);
        return matchQ && matchF && matchU;
      }).sort((a, b) => {
        if (userSort === 'newest') return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        if (userSort === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        return nameOf(a).localeCompare(nameOf(b));
      });

      const pg = window.DS.paginate(filtered, userPage, 10, 'users');
      const sub = $('#users-count-sub', v);
      if (sub) {
        sub.textContent = (userQuery || userFilter || unitFilter)
          ? `${filtered.length} matching user${filtered.length === 1 ? '' : 's'} of ${people.length}`
          : `${people.length} user${people.length === 1 ? '' : 's'} registered in workspace`;
      }
      const pgTag = $('#users-pg-tag', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;

      const body = $('#users-list-body', v);
      if (!body) return;

      body.innerHTML = pg.items.length ? `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Contact</th>
                  <th>Unit(s) &amp; Role</th>
                  <th>Access</th>
                  <th>Status</th>
                  <th>Joined</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pg.items.map(p => {
                  const isSelf = p.id === S.user.id;
                  const myMemberships = um.filter(u => u.user_id === p.id);
                  const myUnits = myMemberships.map(u => {
                    const un = unitMap[u.unit_id];
                    const pos = posMap[u.position_id];
                    return un ? { unitName: un, posTitle: pos } : null;
                  }).filter(Boolean);

                  const initials = window.DS.getInitials(nameOf(p));
                  const jobRole = (p.role && !['Member', 'Admin'].includes(p.role))
                    ? p.role
                    : (myUnits.find(x => x.posTitle)?.posTitle || (p.access_level === 'Admin' ? 'Administrator' : 'Team Member'));

                  const actions = [
                    { label: 'View user details', icon: IC.eye, attrs: `data-view-user="${p.id}"` },
                    { label: 'Edit user details', icon: IC.edit, attrs: `data-edit-user="${p.id}"` },
                    { divider: true },
                    { label: 'Reset password', icon: IC.key, attrs: `data-pw="${p.id}"` },
                    p.access_level === 'Admin'
                      ? { label: 'Make member', icon: IC.users, attrs: `data-demote="${p.id}"`, disabled: isSelf }
                      : { label: 'Make admin', icon: IC.shield, attrs: `data-promote="${p.id}"` },
                    {
                      label: p.active === false ? 'Reactivate account' : 'Deactivate account',
                      icon: p.active === false ? IC.check : IC.ban,
                      attrs: `data-tog="${p.id}" data-active="${p.active === false ? '0' : '1'}"`,
                      disabled: isSelf,
                    },
                    { divider: true },
                    {
                      label: 'Delete user',
                      icon: IC.trash,
                      isAlert: true,
                      attrs: `data-del-user="${p.id}"`,
                      disabled: isSelf,
                    },
                  ];

                  return `
                    <tr>
                      <td>
                        <div class="cell-user">
                          <div class="cell-avatar ${p.active === false ? 'inactive' : p.access_level === 'Admin' ? 'admin' : ''}">${esc(initials)}</div>
                          <div class="cell-stack">
                            <span class="cell-primary">${esc(nameOf(p))}${isSelf ? ' <span class="tiny muted" style="font-weight:600">(You)</span>' : ''}</span>
                            <span class="cell-secondary">${esc(jobRole)}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div class="cell-stack">
                          <span class="cell-primary" style="font-weight:600">${esc(p.email || '—')}</span>
                          <span class="cell-secondary">${esc(p.phone || 'No phone on file')}</span>
                        </div>
                      </td>
                      <td class="col-nowrap">
                        ${myUnits.length
                          ? `<div class="cell-tags">${myUnits.map(mu => `<span class="tag muted-tag">${esc(mu.unitName)}${mu.posTitle ? ` · ${esc(mu.posTitle)}` : ''}</span>`).join('')}</div>`
                          : '<span class="muted small">Unassigned</span>'}
                      </td>
                      <td class="col-nowrap">
                        <span class="tag ${p.access_level === 'Admin' ? 'brand' : 'muted-tag'}">${esc(p.access_level || 'Member')}</span>
                      </td>
                      <td class="col-nowrap">
                        <div class="cell-tags">
                          ${p.active === false ? '<span class="tag alert">Deactivated</span>' : '<span class="tag ok">Active</span>'}
                          ${p.must_change_password ? '<span class="tag muted-tag" title="Temporary password active">Temp PW</span>' : ''}
                        </div>
                      </td>
                      <td class="col-nowrap">
                        <span class="cell-secondary">${p.created_at ? fmtD(p.created_at.slice(0, 10)) : '—'}</span>
                      </td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          <button type="button" class="btn sm ghost" data-view-user="${p.id}">View</button>
                          <button type="button" class="btn sm" data-edit-user="${p.id}">Edit</button>
                          ${window.DS.renderActionMenu(actions)}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${pg.renderBar('users')}
        </div>
      ` : emptyState(
        (userQuery || userFilter || unitFilter) ? 'No matching users' : 'No users yet',
        (userQuery || userFilter || unitFilter) ? 'Try clearing the search query or unit/role filter.' : 'Create the first team account using the Add user button.',
        (userQuery || userFilter || unitFilter)
          ? '<button type="button" class="btn sm" id="u-clear-filters">Clear filters</button>'
          : '<button type="button" class="btn accent sm" id="u-empty-create">+ Add user</button>'
      );

      $$('[data-view-user]', body).forEach(b => b.addEventListener('click', () => openUserModal(b.dataset.viewUser)));
      $$('[data-edit-user]', body).forEach(b => b.addEventListener('click', () => openEditUserModal(b.dataset.editUser)));
      $$('[data-del-user]', body).forEach(b => b.addEventListener('click', () => deleteUser(b.dataset.delUser)));
      $$('[data-pw]', body).forEach(b => b.addEventListener('click', () => resetUserPassword(b.dataset.pw)));
      $$('[data-promote]', body).forEach(b => b.addEventListener('click', () => promoteUser(b.dataset.promote)));
      $$('[data-demote]', body).forEach(b => b.addEventListener('click', () => demoteUser(b.dataset.demote)));
      $$('[data-tog]', body).forEach(b => b.addEventListener('click', () => toggleUserActive(b.dataset.tog, b.dataset.active === '1')));
      $('#u-clear-filters', body)?.addEventListener('click', () => {
        userQuery = ''; userFilter = ''; unitFilter = ''; userPage = 1;
        if ($('#u-q', v)) $('#u-q', v).value = '';
        if ($('#u-unit-filter', v)) $('#u-unit-filter', v).value = '';
        $$('[data-uf-chip]', v).forEach(c => c.classList.toggle('active', !c.dataset.ufChip));
        renderUsersList();
      });
      $('#u-empty-create', body)?.addEventListener('click', openCreateUserModal);

      window.DS.initActionMenus(body);
      window.DS.bindPagination(body, (newPage) => { userPage = newPage; renderUsersList(); });
    }

    $('#hdr-add-user-btn')?.addEventListener('click', openCreateUserModal);
    $('#card-add-user-btn', v)?.addEventListener('click', openCreateUserModal);

    $$('[data-uf-chip]', v).forEach(chip => chip.addEventListener('click', () => {
      userFilter = chip.dataset.ufChip || '';
      userPage = 1;
      $$('[data-uf-chip]', v).forEach(c => c.classList.toggle('active', c === chip));
      renderUsersList();
    }));
    $('#u-unit-filter', v)?.addEventListener('change', (e) => {
      unitFilter = e.target.value;
      userPage = 1;
      renderUsersList();
    });
    $('#u-q', v)?.addEventListener('input', (e) => {
      userQuery = e.target.value.toLowerCase().trim();
      userPage = 1;
      renderUsersList();
    });
    $('#u-sort', v)?.addEventListener('change', (e) => {
      userSort = e.target.value;
      userPage = 1;
      renderUsersList();
    });
    $('#u-reset', v)?.addEventListener('click', () => {
      userQuery = ''; userFilter = ''; unitFilter = ''; userSort = 'name'; userPage = 1;
      if ($('#u-q', v)) $('#u-q', v).value = '';
      if ($('#u-unit-filter', v)) $('#u-unit-filter', v).value = '';
      if ($('#u-sort', v)) $('#u-sort', v).value = 'name';
      $$('[data-uf-chip]', v).forEach(c => c.classList.toggle('active', !c.dataset.ufChip));
      renderUsersList();
    });

    renderUsersList();
  };

  /* ============================================================
     UNITS & ROLES (3 Core Units: Product Operations, User Acquisition, Internal Operations)
     ============================================================ */
  window.renderUnitsAdmin = async function (v) {
    const [units, people, positions, um] = await Promise.all([
      loadUnits(),
      loadPeople(),
      loadPositions(),
      sb.from('unit_members').select('*').then(r => r.data || []),
    ]);
    const activePeople = people.filter(p => p.active !== false);
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const posMap = Object.fromEntries(positions.map(p => [p.id, p.title]));

    v.innerHTML = `
      <div class="stat-grid">
        <div class="stat accent"><div class="num">${units.length}</div><div class="cap">Active units</div></div>
        <div class="stat ok"><div class="num">${um.length}</div><div class="cap">Member placements</div></div>
        <div class="stat"><div class="num">${positions.length}</div><div class="cap">Defined role titles</div></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Organizational units &amp; rosters</h3>
            <p class="small muted" style="margin-top:2px">Product Operations (Technology), User Acquisition, and Internal Operations</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="tag muted-tag">${units.length} unit${units.length === 1 ? '' : 's'}</span>
            <button type="button" class="btn primary sm" id="open-create-unit-btn">+ New unit</button>
          </div>
        </div>

        ${units.length ? units.map(u => {
          const members = um.filter(m => m.unit_id === u.id);
          const lead = u.lead_id ? pmap[u.lead_id] : null;
          return `
            <div class="unit-card">
              <div class="unit-card-head">
                <div class="ds-list-main">
                  <div class="cell-icon">${IC.units}</div>
                  <div class="ds-list-content">
                    <div class="ds-list-title-row">
                      <span class="ds-list-title" style="font-size:15px">${esc(u.name)}</span>
                      ${unitRemitBadge(u)}
                      <span class="tag muted-tag">${members.length} member${members.length === 1 ? '' : 's'}</span>
                      ${lead ? `<span class="tag">Lead: ${esc(nameOf(lead))}</span>` : '<span class="tag muted-tag">No lead assigned</span>'}
                    </div>
                    ${u.description ? `<div class="ds-list-sub" style="margin-top:4px">${esc(u.description)}</div>` : ''}
                  </div>
                </div>
                <div class="unit-head-actions" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  <button type="button" class="btn accent sm" data-addm="${u.id}">+ Add members</button>
                  <button type="button" class="btn sm" data-editunit="${u.id}">Edit unit</button>
                  <button type="button" class="btn sm ghost alert" data-delunit="${u.id}">Delete</button>
                </div>
              </div>
              <div class="unit-card-body" style="padding:0">
                ${members.length ? `
                  <div class="table-wrap" style="border:0;border-radius:0">
                    <table class="ds ds-compact">
                      <thead>
                        <tr>
                          <th>Member</th>
                          <th>Work Email</th>
                          <th>Role in Unit</th>
                          <th>Account Status</th>
                          <th class="col-actions">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${members.map(m => {
                          const person = pmap[m.user_id];
                          const mName = nameOf(person);
                          const roleTitle = posMap[m.position_id] || 'Member';
                          return `
                            <tr>
                              <td>
                                <div class="cell-user">
                                  <div class="cell-avatar ${person?.access_level === 'Admin' ? 'admin' : ''}">${esc(window.DS.getInitials(mName))}</div>
                                  <div class="cell-stack">
                                    <span class="cell-primary">${esc(mName)}</span>
                                    <span class="cell-secondary">${esc(person?.access_level || 'Member')}</span>
                                  </div>
                                </div>
                              </td>
                              <td class="col-nowrap"><span class="cell-secondary">${esc(person?.email || '—')}</span></td>
                              <td class="col-nowrap"><span class="tag brand">${esc(roleTitle)}</span></td>
                              <td class="col-nowrap">${person?.active === false ? '<span class="tag alert">Deactivated</span>' : '<span class="tag ok">Active</span>'}</td>
                              <td class="col-actions">
                                <div class="cell-actions">
                                  <button type="button" class="btn sm ghost" data-chrole="${m.id}" data-curpos="${m.position_id || ''}" data-who="${esc(mName)}">Change role</button>
                                  <button type="button" class="btn sm ghost alert" data-rmm="${m.id}" data-who="${esc(mName)}" aria-label="Remove ${esc(mName)} from unit">Remove</button>
                                </div>
                              </td>
                            </tr>
                          `;
                        }).join('')}
                      </tbody>
                    </table>
                  </div>
                ` : '<div class="small muted" style="padding:16px 18px">No members assigned to this unit yet. Click <b>+ Add members</b> to assign teammates.</div>'}
              </div>
            </div>
          `;
        }).join('') : emptyState('No units yet', 'Create your organizational units to group members, OKRs, and unit channels.')}
      </div>`;

    $('#open-create-unit-btn', v)?.addEventListener('click', () => {
      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">Create a new unit</h2>
            <p class="muted small" style="margin:0">Define a team unit, assign an optional lead, and describe its operational scope.</p>
          </div>
          <button type="button" class="btn sm ghost" id="nu2-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="nu2-form" novalidate>
          <div class="field"><label class="label" for="un-name">Unit name *</label><input class="input" id="un-name" required placeholder="e.g. Product Operations"></div>
          <div class="field"><label class="label" for="un-lead">Unit lead</label><select class="input" id="un-lead"><option value="">No lead yet</option>${activePeople.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}</select></div>
          <div class="field"><label class="label" for="un-desc">Description</label><textarea class="input" id="un-desc" placeholder="What this unit owns and delivers"></textarea></div>
          <div class="error-box hidden" id="nu2-error" style="margin-bottom:14px"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="nu2-cancel">Cancel</button>
            <button class="btn primary" id="nu2-submit" type="submit">Create unit</button>
          </div>
        </form>
      `);
      $('#nu2-close')?.addEventListener('click', window.DS.modal.close);
      $('#nu2-cancel')?.addEventListener('click', window.DS.modal.close);
      $('#nu2-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#nu2-error');
        const btn = $('#nu2-submit');
        err.classList.add('hidden'); err.classList.remove('show');
        const name = $('#un-name').value.trim();
        if (!name) { err.textContent = 'Unit name is required.'; err.classList.remove('hidden'); err.classList.add('show'); return; }
        if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
        const { error } = await sb.from('units').insert({ name, description: $('#un-desc').value.trim() || null, lead_id: $('#un-lead').value || null });
        if (error) {
          err.textContent = error.message; err.classList.remove('hidden'); err.classList.add('show');
          if (btn) { btn.disabled = false; btn.textContent = 'Create unit'; }
          return;
        }
        await audit('unit_created', 'units:' + name);
        window.DS.modal.close();
        toast('✓ Unit created.');
        window.DS.navigate('units');
      });
    });

    $$('[data-addm]', v).forEach(b => b.addEventListener('click', () => {
      const unitObj = units.find(u => u.id === b.dataset.addm);
      addMemberModal(b.dataset.addm, unitOptionLabel(unitObj), activePeople, positions, um);
    }));
    $$('[data-editunit]', v).forEach(b => b.addEventListener('click', () => {
      const unitObj = units.find(u => u.id === b.dataset.editunit);
      if (unitObj) editUnitModal(unitObj, activePeople);
    }));
    $$('[data-chrole]', v).forEach(b => b.addEventListener('click', () => {
      changeMemberRoleModal(b.dataset.chrole, b.dataset.who, b.dataset.curpos, positions);
    }));
    $$('[data-rmm]', v).forEach(b => b.addEventListener('click', async () => {
      const ok = await window.DS.confirmModal({
        title: 'Remove from unit',
        message: `Remove ${b.dataset.who || 'this member'} from the unit?`,
        confirmLabel: 'Remove member',
        isAlert: true,
      });
      if (!ok) return;
      await sb.from('unit_members').delete().eq('id', b.dataset.rmm);
      await audit('unit_member_removed', 'unit_members:' + b.dataset.rmm);
      toast('Member removed from unit.');
      window.DS.navigate('units');
    }));
    $$('[data-delunit]', v).forEach(b => b.addEventListener('click', async () => {
      const unitObj = units.find(u => u.id === b.dataset.delunit);
      const ok = await window.DS.confirmModal({
        title: 'Delete unit',
        message: `Delete "${unitObj?.name || 'this unit'}"? Its member assignments and linked unit channels will be removed.`,
        confirmLabel: 'Delete unit',
        isAlert: true,
      });
      if (!ok) return;
      await sb.from('units').delete().eq('id', b.dataset.delunit);
      await audit('unit_deleted', 'units:' + b.dataset.delunit, unitObj?.name || null, null);
      toast('Unit deleted.', true);
      window.DS.navigate('units');
    }));
  };

  function editUnitModal(unit, people) {
    window.DS.modal.open(`
      <div class="modal-head">
        <div>
          <h2 style="margin:0 0 4px">Edit unit</h2>
          <p class="muted small" style="margin:0">${esc(unit.name)}</p>
        </div>
        <button type="button" class="btn sm ghost" id="eu-close" aria-label="Close" style="padding:4px 8px">✕</button>
      </div>
      <form id="eu-form" novalidate>
        <div class="field"><label class="label" for="eu-name">Unit name</label><input class="input" id="eu-name" required value="${esc(unit.name)}"></div>
        <div class="field"><label class="label" for="eu-desc">Description</label><textarea class="input" id="eu-desc" placeholder="What this unit owns">${esc(unit.description || '')}</textarea></div>
        <div class="field"><label class="label" for="eu-lead">Unit lead</label>
          <select class="input" id="eu-lead"><option value="">No lead</option>${people.map(p => `<option value="${p.id}" ${unit.lead_id === p.id ? 'selected' : ''}>${esc(nameOf(p))}</option>`).join('')}</select></div>
        <div class="modal-actions">
          <button class="btn" type="button" id="eu-cancel">Cancel</button>
          <button class="btn primary" type="submit" id="eu-save">Save changes</button>
        </div>
      </form>
    `);
    $('#eu-close')?.addEventListener('click', window.DS.modal.close);
    $('#eu-cancel')?.addEventListener('click', window.DS.modal.close);
    $('#eu-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#eu-name').value.trim();
      if (!name) return toast('Unit name is required.', true);
      const btn = $('#eu-save');
      if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
      const { error } = await sb.from('units').update({
        name,
        description: $('#eu-desc').value.trim() || null,
        lead_id: $('#eu-lead').value || null,
      }).eq('id', unit.id);
      if (error) { toast(error.message, true); if (btn) { btn.disabled = false; btn.textContent = 'Save changes'; } return; }
      try {
        await sb.from('channels').update({ display_name: name }).eq('unit_id', unit.id);
      } catch {}
      await audit('unit_updated', 'units:' + unit.id, unit.name, name);
      window.DS.modal.close();
      toast('✓ Unit updated.');
      window.DS.navigate('units');
    });
  }

  function changeMemberRoleModal(membershipId, memberName, currentPosId, positions) {
    window.DS.modal.open(`
      <div class="modal-head">
        <div>
          <h2 style="margin:0 0 4px">Change unit role</h2>
          <p class="muted small" style="margin:0">${esc(memberName || 'Team member')}</p>
        </div>
        <button type="button" class="btn sm ghost" id="cr-close" aria-label="Close" style="padding:4px 8px">✕</button>
      </div>
      <form id="cr-form" novalidate>
        <div class="field"><label class="label" for="cr-pos">Existing role title</label>
          <select class="input" id="cr-pos"><option value="">Member</option>${positions.map(p => `<option value="${p.id}" ${currentPosId === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select></div>
        <div class="field"><label class="label" for="cr-newpos">Or create a new role title</label><input class="input" id="cr-newpos" placeholder="e.g. Tech Lead, Growth Specialist"></div>
        <div class="modal-actions">
          <button class="btn" type="button" id="cr-cancel">Cancel</button>
          <button class="btn primary" type="submit">Save role</button>
        </div>
      </form>
    `);
    $('#cr-close')?.addEventListener('click', window.DS.modal.close);
    $('#cr-cancel')?.addEventListener('click', window.DS.modal.close);
    $('#cr-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      let posId = $('#cr-pos').value || null;
      const np = ($('#cr-newpos').value || '').trim();
      if (np) posId = await ensurePositionId(np);
      const { error } = await sb.from('unit_members').update({ position_id: posId }).eq('id', membershipId);
      if (error) return toast(error.message, true);
      await audit('unit_member_role_changed', 'unit_members:' + membershipId);
      window.DS.modal.close();
      toast('✓ Role updated.');
      window.DS.navigate('units');
    });
  }

  function addMemberModal(unitId, unitName, people, positions, um) {
    const inUnit = new Set(um.filter(m => m.unit_id === unitId).map(m => m.user_id));
    const avail = people.filter(p => !inUnit.has(p.id));
    window.DS.modal.open(`
      <div class="modal-head">
        <div>
          <h2 style="margin:0 0 4px">Add members to unit</h2>
          <p class="muted small" style="margin:0">${esc(unitName)} · Pick one or more team members</p>
        </div>
        <button type="button" class="btn sm ghost" id="am-close" aria-label="Close" style="padding:4px 8px">✕</button>
      </div>
      <form id="am-form" novalidate>
        <div class="field">
          <label class="label">Select members</label>
          ${window.DS.renderMemberPicker({ id: 'am-users', people: avail, emptyHint: 'Everyone active is already in this unit.' })}
        </div>
        <div class="field"><label class="label" for="am-pos">Role in unit</label>
          <select class="input" id="am-pos"><option value="">Member</option>${positions.map(p => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></div>
        <div class="field"><label class="label" for="am-newpos">Or add a new role title</label><input class="input" id="am-newpos" placeholder="e.g. Engineer, Acquisition Specialist"></div>
        <div class="modal-actions">
          <button class="btn" type="button" id="am-cancel">Cancel</button>
          <button class="btn accent" type="submit" id="am-submit" ${avail.length ? '' : 'disabled'}>Add selected to unit</button>
        </div>
      </form>`);
    const picker = window.DS.bindMemberPicker(document, 'am-users');
    $('#am-close')?.addEventListener('click', window.DS.modal.close);
    $('#am-cancel')?.addEventListener('click', window.DS.modal.close);
    $('#am-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const userIds = picker.getSelected();
      if (!userIds.length) return toast('Select at least one member to add.', true);
      const btn = $('#am-submit');
      if (btn) { btn.disabled = true; btn.textContent = 'Adding…'; }
      let posId = $('#am-pos').value || null;
      const np = ($('#am-newpos').value || '').trim();
      if (np) posId = await ensurePositionId(np);
      const rows = userIds.map(uid => ({ user_id: uid, unit_id: unitId, position_id: posId }));
      const { error } = await sb.from('unit_members').insert(rows);
      if (error) {
        toast(error.message, true);
        if (btn) { btn.disabled = false; btn.textContent = 'Add selected to unit'; }
        return;
      }
      await audit('unit_member_added', 'unit_members:' + unitId, null, `${userIds.length} member(s)`);
      window.DS.modal.close();
      toast(`✓ Added ${userIds.length} member${userIds.length === 1 ? '' : 's'} to unit.`);
      window.DS.navigate('units');
    });
  }

  /* ============================================================
     TASKS & OKRs (admin)
     ============================================================ */
  window.renderTasksAdmin = async function (v) {
    const [people, units, { data: tasks }, { data: okrs }, { data: krs }] = await Promise.all([
      loadPeople(), loadUnits(),
      sb.from('tasks').select('*').order('due_date'),
      sb.from('okrs').select('*').order('created_at', { ascending: false }),
      sb.from('key_results').select('*'),
    ]);
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const unitMap = Object.fromEntries(units.map(u => [u.id, u.name]));
    const date = todayLagos();
    const { data: assignees } = await sb.from('task_assignees').select('*');

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Create a task</h3>
            <p class="small muted" style="margin-top:2px">Assign deliverables to a team member, unit, and optional OKR</p>
          </div>
        </div>
        <form id="nt-form" novalidate>
          <div class="field"><label class="label" for="nt-title">Title</label><input class="input" id="nt-title" required placeholder="Draft the reseller pricing sheet"></div>
          <div class="field"><label class="label" for="nt-desc">Description</label><textarea class="input" id="nt-desc" placeholder="What done looks like"></textarea></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="nt-status">Status</label><select class="input" id="nt-status">${TASK_STATUS.map(s => `<option>${s}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="nt-pri">Priority</label><select class="input" id="nt-pri"><option>Low</option><option selected>Medium</option><option>High</option><option>Critical</option></select></div>
            <div class="field"><label class="label" for="nt-due">Due date</label><input class="input" id="nt-due" type="date"></div>
            <div class="field"><label class="label" for="nt-assignee">Assign to member</label><select class="input" id="nt-assignee"><option value="">Nobody yet</option>${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="nt-unit">Assign to unit</label><select class="input" id="nt-unit"><option value="">No unit</option>${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="nt-okr">Link to OKR</label><select class="input" id="nt-okr"><option value="">No OKR</option>${(okrs || []).map(o => `<option value="${o.id}">${esc(o.title || o.objective || 'OKR')}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label class="label" for="nt-ev">Evidence link (URL)</label><input class="input" id="nt-ev" type="url" placeholder="https://drive.google.com/…"></div>
          <div class="error-box hidden" id="nt-error" style="margin-bottom:14px"></div>
          <button class="btn primary" type="submit">Create task</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Tasks</h3>
            <p class="small muted" id="tf-sub" style="margin-top:2px">${(tasks || []).length} total deliverables</p>
          </div>
          <span class="tag muted-tag" id="tf-pg-tag">Page 1 of 1</span>
        </div>
        ${(tasks || []).length ? `
          <div class="record-filters">
            <input class="input rf-search" id="tf-q" type="search" placeholder="Search task title, description, or assignee…" aria-label="Search tasks">
            <select class="input rf-select" id="tf-status" aria-label="Filter tasks by status">
              <option value="">All statuses</option>${TASK_STATUS.map(s => `<option>${s}</option>`).join('')}
              <option value="__overdue__">Overdue only</option>
            </select>
            <select class="input rf-select" id="tf-who" aria-label="Filter by assignee">
              <option value="">All members</option>
              ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
              <option value="__unassigned__">Unassigned</option>
            </select>
            <select class="input rf-select" id="tf-unit" aria-label="Filter by unit">
              <option value="">All units</option>
              ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="tf-pri" aria-label="Filter by priority">
              <option value="">All priorities</option>
              <option value="Critical">Critical</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Low">Low</option>
            </select>
            <select class="input rf-select" id="tf-sort" aria-label="Sort tasks">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="due_asc">Sort: Earliest due date</option>
              <option value="priority">Sort: Highest priority</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="tf-reset">Reset</button>
          </div>
        ` : ''}
        <div id="tasks-admin-body"></div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Create an OKR</h3>
            <p class="small muted" style="margin-top:2px">Define company-wide or unit-level objectives and measurable key results</p>
          </div>
        </div>
        <form id="no-form" novalidate>
          <div class="field"><label class="label" for="ok-title">Objective</label><input class="input" id="ok-title" required placeholder="e.g. Increase product adoption"></div>
          <div class="field"><label class="label" for="ok-desc">Description</label><textarea class="input" id="ok-desc"></textarea></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="ok-unit">Unit</label><select class="input" id="ok-unit"><option value="">Company-wide</option>${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="ok-status">Status</label><select class="input" id="ok-status"><option>On Track</option><option>At Risk</option><option>Off Track</option><option>Done</option></select></div>
            <div class="field"><label class="label" for="ok-prog">Progress %</label><input class="input" id="ok-prog" type="number" min="0" max="100" value="0"></div>
          </div>
          <div class="field"><label class="label" for="ok-kr">Key result</label><input class="input" id="ok-kr" placeholder="e.g. 50 active enterprise clients"></div>
          <div class="error-box hidden" id="ok-error" style="margin-bottom:14px"></div>
          <button class="btn primary" type="submit">Create OKR</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>OKRs</h3>
            <p class="small muted" id="ok-sub" style="margin-top:2px">${(okrs || []).length} objective${(okrs || []).length === 1 ? '' : 's'} tracked</p>
          </div>
          <span class="tag muted-tag" id="ok-pg-tag">Page 1 of 1</span>
        </div>
        ${(okrs || []).length ? `
          <div class="record-filters">
            <input class="input rf-search" id="ok-q" type="search" placeholder="Search objective or key result…" aria-label="Search OKRs">
            <select class="input rf-select" id="ok-f-unit" aria-label="Filter OKRs by unit">
              <option value="">All scopes</option>
              <option value="__company__">Company-wide</option>
              ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="ok-f-status" aria-label="Filter OKRs by status">
              <option value="">All statuses</option>
              <option value="On Track">On Track</option>
              <option value="At Risk">At Risk</option>
              <option value="Off Track">Off Track</option>
              <option value="Done">Done</option>
            </select>
            <select class="input rf-select" id="ok-f-sort" aria-label="Sort OKRs">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="prog_desc">Sort: Highest progress</option>
              <option value="prog_asc">Sort: Lowest progress</option>
            </select>
          </div>
          <div id="okrs-admin-body"></div>
        ` : emptyState('No OKRs yet', 'Create an objective above, then attach key results to it.')}
      </div>`;

    $('#nt-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#nt-error');
      err.classList.remove('show');
      const title = $('#nt-title').value.trim();
      if (!title) { err.textContent = 'Task title is required.'; err.classList.add('show'); return; }
      const status = $('#nt-status').value;
      const { data: created, error } = await sb.from('tasks').insert({
        title, description: $('#nt-desc').value.trim() || null,
        status: status === 'In progress' ? 'In Progress' : status === 'In review' ? 'In Review' : status === 'To do' ? 'To Do' : status,
        priority: $('#nt-pri').value, due_date: $('#nt-due').value || null,
        assignee_id: $('#nt-assignee').value || null,
        unit_id: $('#nt-unit').value || null,
        okr_id: $('#nt-okr').value || null,
        evidence_url: $('#nt-ev').value.trim() || null,
        created_by: S.user.id,
      }).select().single();
      if (error) { err.textContent = error.message; err.classList.add('show'); return; }
      const aid = $('#nt-assignee').value;
      if (aid) await sb.from('task_assignees').insert({ task_id: created.id, user_id: aid, assigned_by: S.user.id });
      await audit('task_created', 'tasks:' + created.id, null, title);
      toast('Task created.');
      window.DS.navigate('tasks');
    });

    $('#no-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#ok-error');
      err.classList.remove('show');
      const title = $('#ok-title').value.trim();
      if (!title) { err.textContent = 'Objective is required.'; err.classList.add('show'); return; }
      const { data: created, error } = await sb.from('okrs').insert({
        title, description: $('#ok-desc').value.trim() || null,
        unit_id: $('#ok-unit').value || null,
        status: $('#ok-status').value,
        progress: Math.max(0, Math.min(100, Number($('#ok-prog').value) || 0)),
      }).select().single();
      if (error) { err.textContent = error.message; err.classList.add('show'); return; }
      const kr = ($('#ok-kr').value || '').trim();
      if (kr) await sb.from('key_results').insert({ okr_id: created.id, title: kr, progress: 0 });
      await audit('okr_created', 'okrs:' + created.id, null, title);
      toast('OKR created.');
      window.DS.navigate('tasks');
    });

    let taskPage = 1;
    let taskFilter = '';
    let taskQuery = '';
    let taskWho = '';
    let taskUnit = '';
    let taskPri = '';
    let taskSort = 'newest';

    const deleteTaskById = async (taskId, btnEl) => {
      const ok = await window.DS.confirmModal({
        title: 'Delete task',
        message: 'Are you sure you want to permanently delete this task?',
        confirmLabel: 'Delete task',
        isAlert: true,
      });
      if (!ok) return;
      if (btnEl) btnEl.disabled = true;
      const { error } = await sb.from('tasks').delete().eq('id', taskId);
      if (error) { toast(error.message, true); if (btnEl) btnEl.disabled = false; return; }
      toast('✓ Task deleted.');
      window.DS.navigate('tasks');
    };

    const updateAdminTaskStatus = async (taskId, rawStatus) => {
      const map = { 'To do': 'To Do', 'In progress': 'In Progress', 'In review': 'In Review', 'Done': 'Done' };
      const newSt = map[rawStatus] || rawStatus;
      const { error } = await sb.from('tasks').update({ status: newSt }).eq('id', taskId);
      if (error) { toast(error.message, true); return false; }
      const item = (tasks || []).find(x => x.id === taskId);
      if (item) item.status = newSt;
      await audit('task_status_changed', 'tasks:' + taskId, null, newSt);
      const recipientIds = [...new Set([
        ...(assignees || []).filter(a => a.task_id === taskId).map(a => a.user_id),
        item?.assignee_id,
      ].filter(Boolean))];
      if (recipientIds.length && item) {
        const isDone = newSt === 'Done';
        const title = isDone ? `Task completed: ${item.title}` : `Task updated (${newSt}): ${item.title}`;
        const body = isDone
          ? 'This deliverable has been marked Done.'
          : `Task status changed to ${newSt}.`;
        await Promise.allSettled(recipientIds.map(uid =>
          sb.from('notifications').insert({ user_id: uid, type: 'task', title, body, link_tab: 'tasks' })
        ));
      }
      renderTasksBody();
      toast(newSt === 'Done' ? '✓ Task marked Done and assignee notified.' : 'Task status updated.');
      return true;
    };

    const openTaskModal = (taskId) => {
      const t = (tasks || []).find(x => x.id === taskId);
      if (!t) return;
      const as = (assignees || []).filter(a => a.task_id === t.id).map(a => nameOf(pmap[a.user_id]));
      if (!as.length && t.assignee_id && pmap[t.assignee_id]) as.push(nameOf(pmap[t.assignee_id]));
      const overdue = t.due_date && t.due_date < date && t.status !== 'Done';
      window.DS.showDetailsModal({
        title: t.title,
        subtitle: `Task · Due ${t.due_date ? fmtD(t.due_date) : 'No deadline'}`,
        iconHtml: IC.tasks,
        badgeHtml: `<span class="tag ${t.status === 'Done' ? 'ok' : (t.status || '').toLowerCase().includes('review') ? 'brand' : 'muted-tag'}">${t.status === 'Done' ? 'Completed' : esc(t.status || 'To do')}</span>`,
        wide: true,
        rows: [
          { label: 'Task title', value: t.title },
          { label: 'Description', value: t.description || 'No additional description provided' },
          { label: 'Assignee(s)', value: as.length ? as.join(', ') : 'Unassigned' },
          { label: 'Assigned unit', value: unitMap[t.unit_id] || 'None' },
          { label: 'Current status', value: t.status || 'To do' },
          { label: 'Priority', value: t.priority || 'Normal' },
          { label: 'Due date', isHtml: true, value: overdue ? `<span class="tag alert">Overdue (${fmtD(t.due_date)})</span>` : (t.due_date ? fmtD(t.due_date) : '—') },
          { label: 'Extension requested', isHtml: true, value: t.extension_requested ? `<span class="tag alert">Yes (${esc(t.extension_note || 'Requested by assignee')})</span>` : 'No' },
          { label: 'Evidence URL', isHtml: true, value: t.evidence_url ? `<a href="${esc(t.evidence_url)}" target="_blank" rel="noopener">Open evidence link ↗</a>` : '<span class="muted">No evidence submitted</span>' },
          { label: 'Task ID', value: t.id },
        ],
        actions: [
          t.evidence_url ? { label: 'Open evidence ↗', href: t.evidence_url } : null,
          { label: 'Edit task', onClick: () => openEditTaskModal(t.id) },
          t.status !== 'Done' ? { label: 'Mark Done', className: 'primary', onClick: () => updateAdminTaskStatus(t.id, 'Done') } : null,
          { label: 'Delete task', className: 'alert', onClick: () => deleteTaskById(t.id) },
        ],
      });
    };

    const openEditTaskModal = (taskId) => {
      const t = (tasks || []).find(x => x.id === taskId);
      if (!t) return;
      const curAssignee = (assignees || []).find(a => a.task_id === t.id)?.user_id || t.assignee_id || '';
      const normSt = normTaskStatus(t.status);
      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">Edit task</h2>
            <p class="muted small" style="margin:0">Update deliverable details, assignee, unit, priority, or deadline.</p>
          </div>
          <button type="button" class="btn sm ghost" id="et-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="et-form" novalidate>
          <div class="field"><label class="label" for="et-title">Title *</label><input class="input" id="et-title" required value="${esc(t.title || '')}"></div>
          <div class="field"><label class="label" for="et-desc">Description</label><textarea class="input" id="et-desc">${esc(t.description || '')}</textarea></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="et-status">Status</label><select class="input" id="et-status">${TASK_STATUS.map(s => `<option ${normSt === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="et-pri">Priority</label><select class="input" id="et-pri">${['Low','Medium','High','Critical'].map(p => `<option ${(t.priority || 'Medium') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="et-due">Due date</label><input class="input" id="et-due" type="date" value="${esc(t.due_date || '')}"></div>
            <div class="field"><label class="label" for="et-assignee">Assign to member</label><select class="input" id="et-assignee"><option value="">Unassigned</option>${people.map(p => `<option value="${p.id}" ${curAssignee === p.id ? 'selected' : ''}>${esc(nameOf(p))}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="et-unit">Assign to unit</label><select class="input" id="et-unit"><option value="">No unit</option>${units.map(u => `<option value="${u.id}" ${t.unit_id === u.id ? 'selected' : ''}>${esc(unitOptionLabel(u))}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="et-okr">Link to OKR</label><select class="input" id="et-okr"><option value="">No OKR</option>${(okrs || []).map(o => `<option value="${o.id}" ${t.okr_id === o.id ? 'selected' : ''}>${esc(o.title || o.objective || 'OKR')}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label class="label" for="et-ev">Evidence link (URL)</label><input class="input" id="et-ev" type="url" value="${esc(t.evidence_url || '')}" placeholder="https://drive.google.com/…"></div>
          <div class="modal-actions">
            <button type="button" class="btn" id="et-cancel">Cancel</button>
            <button type="submit" class="btn primary" id="et-save">Save task changes</button>
          </div>
        </form>
      `, { wide: true });
      $('#et-close')?.addEventListener('click', window.DS.modal.close);
      $('#et-cancel')?.addEventListener('click', window.DS.modal.close);
      $('#et-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = $('#et-title').value.trim();
        if (!title) return toast('Task title is required.', true);
        const btn = $('#et-save');
        if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
        const stMap = { 'To do': 'To Do', 'In progress': 'In Progress', 'In review': 'In Review', 'Done': 'Done' };
        const newAssignee = $('#et-assignee').value || null;
        const { error } = await sb.from('tasks').update({
          title,
          description: $('#et-desc').value.trim() || null,
          status: stMap[$('#et-status').value] || $('#et-status').value,
          priority: $('#et-pri').value,
          due_date: $('#et-due').value || null,
          assignee_id: newAssignee,
          unit_id: $('#et-unit').value || null,
          okr_id: $('#et-okr').value || null,
          evidence_url: $('#et-ev').value.trim() || null,
        }).eq('id', t.id);
        if (error) { toast(error.message, true); if (btn) { btn.disabled = false; btn.textContent = 'Save task changes'; } return; }
        await sb.from('task_assignees').delete().eq('task_id', t.id);
        if (newAssignee) {
          await sb.from('task_assignees').upsert({ task_id: t.id, user_id: newAssignee, assigned_by: S.user.id }, { onConflict: 'task_id,user_id' });
        }
        await audit('task_updated', 'tasks:' + t.id, t.title, title);
        window.DS.modal.close();
        toast('✓ Task updated.');
        window.DS.navigate('tasks');
      });
    };

    function renderTasksBody() {
      const container = $('#tasks-admin-body', v);
      if (!container) return;
      const priRank = (p) => p === 'Critical' ? 0 : p === 'High' ? 1 : p === 'Medium' ? 2 : 3;
      const hasTF = Boolean(taskFilter || taskQuery || taskWho || taskUnit || taskPri || taskSort !== 'newest');
      $('#tf-reset', v)?.classList.toggle('hidden', !hasTF);

      const filtered = (tasks || []).filter(t => {
        const asIds = (assignees || []).filter(a => a.task_id === t.id).map(a => a.user_id);
        if (t.assignee_id && !asIds.includes(t.assignee_id)) asIds.push(t.assignee_id);
        const asNames = asIds.map(uid => nameOf(pmap[uid])).join(' ');
        const isDone = t.status === 'Done';
        const overdue = t.due_date && t.due_date < date && !isDone;
        if (taskFilter === '__overdue__' && !overdue) return false;
        if (taskFilter && taskFilter !== '__overdue__' && normTaskStatus(t.status) !== taskFilter) return false;
        if (taskWho === '__unassigned__' && asIds.length > 0) return false;
        if (taskWho && taskWho !== '__unassigned__' && !asIds.includes(taskWho)) return false;
        if (taskUnit && t.unit_id !== taskUnit) return false;
        if (taskPri && (t.priority || 'Medium') !== taskPri) return false;
        if (taskQuery) {
          const hay = `${t.title || ''} ${t.description || ''} ${asNames} ${unitMap[t.unit_id] || ''}`.toLowerCase();
          if (!hay.includes(taskQuery)) return false;
        }
        return true;
      }).sort((a, b) => {
        if (taskSort === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        if (taskSort === 'due_asc') return String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
        if (taskSort === 'priority') return priRank(a.priority) - priRank(b.priority);
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
      });

      const pg = window.DS.paginate(filtered, taskPage, 10, 'adm-tasks');
      const pgTag = $('#tf-pg-tag', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
      const subEl = $('#tf-sub', v);
      if (subEl) {
        subEl.textContent = (taskFilter || taskQuery || taskWho || taskUnit || taskPri)
          ? `Showing ${filtered.length} matching task${filtered.length === 1 ? '' : 's'} of ${(tasks || []).length}`
          : `${(tasks || []).length} total deliverables`;
      }
      container.innerHTML = filtered.length ? `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Assignee(s)</th>
                  <th>Unit</th>
                  <th>Priority</th>
                  <th>Due Date</th>
                  <th>Status</th>
                  <th>Evidence</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pg.items.map(t => {
                  const as = (assignees || []).filter(a => a.task_id === t.id).map(a => nameOf(pmap[a.user_id]));
                  if (!as.length && t.assignee_id && pmap[t.assignee_id]) as.push(nameOf(pmap[t.assignee_id]));
                  const isDone = t.status === 'Done';
                  const overdue = t.due_date && t.due_date < date && !isDone;
                  const normSt = normTaskStatus(t.status);
                  const actions = [
                    { label: 'View task details', icon: IC.eye, attrs: `data-view-task="${t.id}"` },
                    { label: 'Edit task', icon: IC.edit, attrs: `data-edit-task="${t.id}"` },
                    !isDone ? { label: 'Mark Done', icon: IC.check, attrs: `data-done-task="${t.id}"` } : null,
                    t.evidence_url ? { label: 'Open evidence link', icon: IC.external, attrs: `onclick="window.open('${esc(t.evidence_url)}', '_blank')"` } : null,
                    { divider: true },
                    { label: 'Delete task', icon: IC.trash, isAlert: true, attrs: `data-del-task="${t.id}"` },
                  ];
                  return `
                    <tr>
                      <td>
                        <div class="cell-stack">
                          <span class="cell-primary-wrap">${esc(t.title)}</span>
                          ${t.description ? `<span class="cell-snippet" title="${esc(window.DS.plainText(t.description))}">${esc(window.DS.plainText(t.description))}</span>` : ''}
                        </div>
                      </td>
                      <td class="col-nowrap">${as.length ? `<b>${esc(as.join(', '))}</b>` : '<span class="muted">Unassigned</span>'}</td>
                      <td class="col-nowrap">${unitMap[t.unit_id] ? `<span class="tag muted-tag">${esc(unitMap[t.unit_id])}</span>` : '<span class="muted">—</span>'}</td>
                      <td class="col-nowrap"><span class="tag ${t.priority === 'Critical' || t.priority === 'High' ? 'alert' : 'muted-tag'}">${esc(t.priority || 'Medium')}</span></td>
                      <td class="col-nowrap">
                        ${overdue
                          ? `<span class="tag alert">Overdue · ${fmtD(t.due_date)}</span>`
                          : (t.due_date ? fmtD(t.due_date) : '<span class="muted">No deadline</span>')}
                        ${t.extension_requested ? ' <span class="tag brand">Ext</span>' : ''}
                      </td>
                      <td class="col-nowrap">
                        <select class="input" style="min-height:32px;padding:2px 8px;font-size:12px;width:auto" data-setst="${t.id}" aria-label="Change task status">
                          ${TASK_STATUS.map(s => `<option ${normSt === s ? 'selected' : ''}>${s}</option>`).join('')}
                        </select>
                      </td>
                      <td class="col-nowrap">
                        ${t.evidence_url ? `<a href="${esc(t.evidence_url)}" target="_blank" rel="noopener" class="small">Open ↗</a>` : '<span class="muted small">—</span>'}
                      </td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          <button type="button" class="btn sm ghost" data-view-task="${t.id}">View</button>
                          <button type="button" class="btn sm" data-edit-task="${t.id}">Edit</button>
                          ${window.DS.renderActionMenu(actions)}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${pg.renderBar('adm-tasks')}
        </div>
      ` : emptyState(hasTF ? 'No matching tasks' : 'No tasks yet', hasTF ? 'Try clearing or adjusting your task filters above.' : 'Create one above and assign it to a member or a unit.');

      $$('[data-setst]', container).forEach(sel => sel.addEventListener('change', () => updateAdminTaskStatus(sel.dataset.setst, sel.value)));
      $$('[data-done-task]', container).forEach(b => b.addEventListener('click', () => updateAdminTaskStatus(b.dataset.doneTask, 'Done')));
      $$('[data-view-task]', container).forEach(b => b.addEventListener('click', () => openTaskModal(b.dataset.viewTask)));
      $$('[data-edit-task]', container).forEach(b => b.addEventListener('click', () => openEditTaskModal(b.dataset.editTask)));
      $$('[data-del-task]', container).forEach(b => b.addEventListener('click', () => deleteTaskById(b.dataset.delTask, b)));
      window.DS.initActionMenus(container);
      window.DS.bindPagination(container, (p) => { taskPage = p; renderTasksBody(); });
    }

    renderTasksBody();

    $('#tf-q', v)?.addEventListener('input', (e) => { taskQuery = e.target.value.toLowerCase().trim(); taskPage = 1; renderTasksBody(); });
    $('#tf-status', v)?.addEventListener('change', (e) => { taskFilter = e.target.value; taskPage = 1; renderTasksBody(); });
    $('#tf-who', v)?.addEventListener('change', (e) => { taskWho = e.target.value; taskPage = 1; renderTasksBody(); });
    $('#tf-unit', v)?.addEventListener('change', (e) => { taskUnit = e.target.value; taskPage = 1; renderTasksBody(); });
    $('#tf-pri', v)?.addEventListener('change', (e) => { taskPri = e.target.value; taskPage = 1; renderTasksBody(); });
    $('#tf-sort', v)?.addEventListener('change', (e) => { taskSort = e.target.value; taskPage = 1; renderTasksBody(); });
    $('#tf-reset', v)?.addEventListener('click', () => {
      taskFilter = ''; taskQuery = ''; taskWho = ''; taskUnit = ''; taskPri = ''; taskSort = 'newest'; taskPage = 1;
      ['#tf-q', '#tf-status', '#tf-who', '#tf-unit', '#tf-pri'].forEach(sel => { if ($(sel, v)) $(sel, v).value = ''; });
      if ($('#tf-sort', v)) $('#tf-sort', v).value = 'newest';
      renderTasksBody();
    });

    const openAddKrModal = (okrId) => {
      window.DS.modal.open(`
        <div class="modal-head">
          <h2 style="margin:0">Add a key result</h2>
          <button type="button" class="btn sm ghost" id="kr-close-x" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="kr-form" novalidate>
          <div class="field"><label class="label" for="kr-title">Key result</label><input class="input" id="kr-title" required placeholder="30 active resellers"></div>
          <div class="field"><label class="label" for="kr-target">Target</label><input class="input" id="kr-target" placeholder="30 resellers"></div>
          <div class="field"><label class="label" for="kr-cur">Current</label><input class="input" id="kr-cur" placeholder="12 resellers"></div>
          <div class="modal-actions">
            <button class="btn" type="button" id="kr-cancel">Cancel</button>
            <button class="btn primary" type="submit">Add key result</button>
          </div>
        </form>`);
      $('#kr-close-x')?.addEventListener('click', window.DS.modal.close);
      $('#kr-cancel').addEventListener('click', window.DS.modal.close);
      $('#kr-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = $('#kr-title').value.trim();
        if (!title) return toast('Key result title is required.', true);
        await sb.from('key_results').insert({ okr_id: okrId, title, target: $('#kr-target').value.trim() || null, current: $('#kr-cur').value.trim() || null, progress: 0 });
        window.DS.modal.close();
        toast('Key result added.');
        window.DS.navigate('tasks');
      });
    };

    if ((okrs || []).length) {
      let okPage = 1, okQ = '', okUnit = '', okStatus = '', okSort = 'newest';
      const renderOkrsBody = () => {
        const okBody = $('#okrs-admin-body', v);
        if (!okBody) return;
        const filteredOkrs = (okrs || []).filter(o => {
          if (okUnit === '__company__' && o.unit_id) return false;
          if (okUnit && okUnit !== '__company__' && o.unit_id !== okUnit) return false;
          if (okStatus && o.status !== okStatus) return false;
          if (okQ) {
            const mine = (krs || []).filter(k => k.okr_id === o.id).map(k => k.title || '').join(' ');
            const hay = `${o.title || o.objective || ''} ${o.description || ''} ${mine}`.toLowerCase();
            if (!hay.includes(okQ)) return false;
          }
          return true;
        }).sort((a, b) => {
          if (okSort === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
          if (okSort === 'prog_desc') return Number(b.progress || 0) - Number(a.progress || 0);
          if (okSort === 'prog_asc') return Number(a.progress || 0) - Number(b.progress || 0);
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        });
        const pg = window.DS.paginate(filteredOkrs, okPage, 10, 'adm-okrs');
        const pgTag = $('#ok-pg-tag', v);
        if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        okBody.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds ds-wide">
                <thead>
                  <tr>
                    <th>Objective</th>
                    <th>Scope</th>
                    <th>Key Results</th>
                    <th>Progress</th>
                    <th>Status</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(o => {
                    const mine = (krs || []).filter(k => k.okr_id === o.id);
                    const prog = Math.max(0, Math.min(100, Number(o.progress || 0)));
                    return `
                      <tr>
                        <td>
                          <div class="cell-stack">
                            <span class="cell-primary-wrap">${esc(o.title || o.objective || 'OKR')}</span>
                            ${o.description ? `<span class="cell-snippet">${esc(window.DS.plainText(o.description))}</span>` : ''}
                          </div>
                        </td>
                        <td class="col-nowrap"><span class="tag muted-tag">${esc(unitMap[o.unit_id] || 'Company-wide')}</span></td>
                        <td>
                          ${mine.length
                            ? `<div class="cell-stack">${mine.map(k => `<span class="small">${esc(k.title)} <span class="muted">(${k.progress || 0}%)</span></span>`).join('')}</div>`
                            : '<span class="muted small">No key results</span>'}
                        </td>
                        <td class="col-nowrap" style="min-width:150px">
                          <div style="display:flex;align-items:center;gap:8px">
                            <div class="progress" style="flex:1;min-width:80px"><div style="width:${prog}%"></div></div>
                            <span class="small" style="font-weight:800;font-variant-numeric:tabular-nums">${prog}%</span>
                          </div>
                        </td>
                        <td class="col-nowrap">${statusTag(o.status)}</td>
                        <td class="col-actions">
                          <div class="cell-actions">
                            <button class="btn sm" type="button" data-addkr="${o.id}">+ Key result</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-okrs')}
          </div>
        ` : `<div class="empty"><div class="hint">No OKRs match your filter.</div></div>`;
        $$('[data-addkr]', okBody).forEach(b => b.addEventListener('click', () => openAddKrModal(b.dataset.addkr)));
        window.DS.bindPagination(okBody, (p) => { okPage = p; renderOkrsBody(); });
      };
      $('#ok-q', v)?.addEventListener('input', (e) => { okQ = e.target.value.toLowerCase().trim(); okPage = 1; renderOkrsBody(); });
      $('#ok-f-unit', v)?.addEventListener('change', (e) => { okUnit = e.target.value; okPage = 1; renderOkrsBody(); });
      $('#ok-f-status', v)?.addEventListener('change', (e) => { okStatus = e.target.value; okPage = 1; renderOkrsBody(); });
      $('#ok-f-sort', v)?.addEventListener('change', (e) => { okSort = e.target.value; okPage = 1; renderOkrsBody(); });
      renderOkrsBody();
    }
  };

  /* ============================================================
     MEETINGS (admin: easy duration creation + post-meeting clock-in/out & understanding matrix)
     ============================================================ */
  window.renderMeetingsAdmin = async function (v) {
    const [people, units, meetingsRes, mergedAtt, umRes] = await Promise.all([
      loadPeople(),
      loadUnits(),
      sb.from('meetings').select('*, units:unit_id(name)').order('starts_at', { ascending: false }),
      window.DS.loadMergedMeetingReports(),
      sb.from('unit_members').select('unit_id,user_id'),
    ]);
    const meetings = meetingsRes.data || [];
    const att = mergedAtt || [];
    const um = umRes.data || [];
    const activePeople = people.filter(p => p.active !== false);
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const list = meetings;
    let meetPage = 1;
    let meetFilter = 'all';
    let meetQuery = '';
    let meetUnit = '';
    let meetMonth = '';
    let meetSort = 'newest';
    const meetMonths = [...new Set(list.map(raw => (window.DS.meeting(raw).starts_at || '').slice(0, 7)).filter(Boolean))].sort().reverse();

    const todayStr = todayLagos();
    const nextHourNum = Math.min(22, new Date().getHours() + 1);
    const defaultStartHHMM = `${String(nextHourNum).padStart(2, '0')}:00`;
    const defaultEndHHMM = `${String(Math.min(23, nextHourNum + 1)).padStart(2, '0')}:00`;

    const addMinutesHHMM = (hhmm, addMin) => {
      const m = String(hhmm || '10:00').match(/^(\d{1,2}):(\d{2})/);
      if (!m) return '11:00';
      const total = (Number(m[1]) * 60 + Number(m[2]) + addMin) % 1440;
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    };

    const liveOrUpcoming = list.filter(m => window.DS.meetingPhase(m).phase !== 'ended');
    const endedMeetings = list.filter(m => window.DS.meetingPhase(m).phase === 'ended');

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Schedule a meeting</h3>
            <p class="small muted" style="margin-top:2px">Set date, start &amp; end time (so expiration is tracked automatically), and invite a unit or team members</p>
          </div>
        </div>
        <form id="nm-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="mt-title">Meeting title *</label><input class="input" id="mt-title" required placeholder="e.g. Weekly Product Operations Sync"></div>
            <div class="field"><label class="label" for="mt-unit">Target unit</label><select class="input" id="mt-unit"><option value="">Everyone (All-Hands)</option>${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}</select></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="mt-date">Meeting date *</label><input class="input" id="mt-date" type="date" required value="${esc(todayStr)}"></div>
            <div class="field"><label class="label" for="mt-start-time">Start time *</label><input class="input" id="mt-start-time" type="time" required value="${esc(defaultStartHHMM)}"></div>
            <div class="field">
              <label class="label" for="mt-end-time">End / expiration time *</label>
              <input class="input" id="mt-end-time" type="time" required value="${esc(defaultEndHHMM)}">
              <div class="duration-chips" id="mt-dur-chips">
                <button type="button" class="dur-chip" data-dur="30">30m</button>
                <button type="button" class="dur-chip" data-dur="45">45m</button>
                <button type="button" class="dur-chip active" data-dur="60">1h</button>
                <button type="button" class="dur-chip" data-dur="90">1.5h</button>
                <button type="button" class="dur-chip" data-dur="120">2h</button>
              </div>
            </div>
          </div>
          <div class="field"><label class="label" for="mt-link">Meeting link (Google Meet / Zoom / Teams URL)</label><input class="input" id="mt-link" type="url" placeholder="https://meet.google.com/…"></div>
          <div class="field"><label class="label" for="mt-desc">Agenda &amp; discussion goals</label><textarea class="input" id="mt-desc" style="min-height:84px" placeholder="Key topics and expected decisions…"></textarea></div>
          <div class="field">
            <div class="pw-label-row">
              <label class="label" style="margin-bottom:0">Invite members</label>
              <span class="tiny muted" id="mt-invite-hint">Select individual members or pick a unit above to pre-select its roster</span>
            </div>
            ${window.DS.renderMemberPicker({ id: 'mt-invite', people: activePeople })}
          </div>
          <div class="error-box hidden" id="nm-error" style="margin-bottom:14px"></div>
          <button class="btn accent" id="nm-submit" type="submit">Schedule meeting &amp; notify attendees</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Meetings &amp; post-meeting attendance reports</h3>
            <p class="small muted" id="adm-mt-sub" style="margin-top:2px">Inspect clock-in/out times, who stayed until close, and what each member understood</p>
          </div>
          <span class="tag muted-tag" id="adm-mt-pg">Page 1 of 1</span>
        </div>

        <div class="rq-toolbar">
          <div class="filter-chips" role="tablist" aria-label="Filter meetings">
            <button type="button" class="filter-chip active" data-mfilter="all">All <span class="chip-count">${list.length}</span></button>
            <button type="button" class="filter-chip" data-mfilter="upcoming">Live &amp; Upcoming <span class="chip-count">${liveOrUpcoming.length}</span></button>
            <button type="button" class="filter-chip" data-mfilter="ended">Ended / Past <span class="chip-count">${endedMeetings.length}</span></button>
          </div>
        </div>

        ${list.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-mt-q" type="search" placeholder="Search meeting title or agenda…" aria-label="Search meetings">
            <select class="input rf-select" id="adm-mt-unit" aria-label="Filter by unit">
              <option value="">All units</option>
              <option value="__everyone__">Everyone (All-Hands)</option>
              ${units.map(u => `<option value="${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-mt-month" aria-label="Filter by month">
              <option value="">All months</option>
              ${meetMonths.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-mt-sort" aria-label="Sort meetings">
              <option value="newest">Sort: Newest date first</option>
              <option value="oldest">Sort: Oldest date first</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="adm-mt-reset">Reset</button>
          </div>
        ` : ''}

        <div id="adm-meetings-body"></div>
      </div>`;

    function renderMeetingsTable() {
      const body = $('#adm-meetings-body', v);
      if (!body) return;
      const hasMF = Boolean(meetFilter !== 'all' || meetQuery || meetUnit || meetMonth || meetSort !== 'newest');
      $('#adm-mt-reset', v)?.classList.toggle('hidden', !hasMF);

      const filtered = list.filter(raw => {
        const m = window.DS.meeting(raw);
        const ph = window.DS.meetingPhase(m);
        if (meetFilter === 'upcoming' && ph.phase === 'ended') return false;
        if (meetFilter === 'ended' && ph.phase !== 'ended') return false;
        if (meetUnit === '__everyone__' && m.unit_id) return false;
        if (meetUnit && meetUnit !== '__everyone__' && m.unit_id !== meetUnit) return false;
        if (meetMonth && !(m.starts_at || '').startsWith(meetMonth)) return false;
        if (meetQuery) {
          const hay = `${m.title || ''} ${m.description || ''} ${m.agenda || ''} ${m.units?.name || ''}`.toLowerCase();
          if (!hay.includes(meetQuery)) return false;
        }
        return true;
      }).sort((a, b) => {
        const pa = window.DS.meetingPhase(a).startMs;
        const pb = window.DS.meetingPhase(b).startMs;
        return meetSort === 'oldest' ? pa - pb : pb - pa;
      });

      const pg = window.DS.paginate(filtered, meetPage, 10, 'adm-meetings');
      const pgTag = $('#adm-mt-pg', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
      const subEl = $('#adm-mt-sub', v);
      if (subEl) {
        subEl.textContent = (meetQuery || meetUnit || meetMonth || meetFilter !== 'all')
          ? `Showing ${filtered.length} matching meeting${filtered.length === 1 ? '' : 's'} of ${list.length}`
          : 'Inspect clock-in/out times, who stayed until close, and what each member understood';
      }

      body.innerHTML = pg.items.length ? `
            <div class="table-shell">
              <div class="table-wrap">
                <table class="ds ds-wide">
                  <thead>
                    <tr>
                      <th>Meeting</th>
                      <th>Schedule</th>
                      <th>State</th>
                      <th>Target Unit</th>
                      <th>Attendance &amp; Reports</th>
                      <th>Links</th>
                      <th class="col-actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${pg.items.map(raw => {
                      const m = window.DS.meeting(raw);
                      const ph = window.DS.meetingPhase(m);
                      const reports = att.filter(a => a.meeting_id === m.id);
                      const submittedReps = reports.filter(a => a.hasSubmittedReport);
                      const yes = reports.filter(a => a.attended && (a.hasSubmittedReport || a.attended === true)).length;
                      const unscored = submittedReps.filter(a => !a.scored).length;

                      const actions = [
                        { label: 'Inspect attendance & reports', icon: IC.eye, attrs: `data-inspect-reports="${m.id}"` },
                        { label: 'Quick tick attendance', icon: IC.users, attrs: `data-att="${m.id}"` },
                        { label: 'Post notes link', icon: IC.report, attrs: `data-notes="${m.id}"` },
                        m.link ? { label: 'Open meeting link', icon: IC.external, attrs: `onclick="window.open('${esc(m.link)}', '_blank')"` } : null,
                        { divider: true },
                        { label: 'Delete meeting', icon: IC.trash, isAlert: true, attrs: `data-del-meeting="${m.id}"` },
                      ];
                      return `
                        <tr>
                          <td>
                            <div class="cell-stack">
                              <span class="cell-primary-wrap">${esc(m.title)}</span>
                              ${(m.description || m.agenda) ? `<span class="cell-snippet" title="${esc(window.DS.plainText(m.description || m.agenda))}">${esc(window.DS.plainText(m.description || m.agenda))}</span>` : ''}
                            </div>
                          </td>
                          <td class="col-nowrap">
                            <div class="cell-stack">
                              <span class="cell-primary">${fmtD((m.starts_at || '').slice(0, 10))}</span>
                              <span class="cell-secondary">${ph.schedStartHHMM} – ${ph.schedEndHHMM} (${ph.durationMin}m)</span>
                            </div>
                          </td>
                          <td class="col-nowrap">
                            ${ph.phase === 'live'
                              ? '<span class="live-pill"><span class="live-dot"></span>Live now</span>'
                              : ph.phase === 'ended'
                                ? '<span class="tag muted-tag">Ended</span>'
                                : '<span class="tag brand">Upcoming</span>'}
                          </td>
                          <td class="col-nowrap"><span class="tag muted-tag">${esc(m.units?.name || 'Everyone')}</span></td>
                          <td class="col-nowrap">
                            <div class="cell-tags">
                              <span class="tag ${submittedReps.length ? 'ok' : 'muted-tag'}">${submittedReps.length} report${submittedReps.length === 1 ? '' : 's'} · ${yes} present</span>
                              ${unscored ? `<span class="tag brand">${unscored} to score</span>` : ''}
                            </div>
                          </td>
                          <td class="col-nowrap">
                            <div class="cell-tags">
                              ${m.link ? `<a href="${esc(m.link)}" target="_blank" rel="noopener" class="small">Join ↗</a>` : ''}
                              ${m.notes_link ? `<a href="${esc(m.notes_link)}" target="_blank" rel="noopener" class="small">Notes ↗</a>` : ''}
                              ${(!m.link && !m.notes_link) ? '<span class="muted small">—</span>' : ''}
                            </div>
                          </td>
                          <td class="col-actions">
                            <div class="cell-actions">
                              <button type="button" class="btn sm primary" data-inspect-reports="${m.id}">Reports (${submittedReps.length})</button>
                              <button type="button" class="btn sm ghost" data-view-meeting="${m.id}">Details</button>
                              ${window.DS.renderActionMenu(actions)}
                            </div>
                          </td>
                        </tr>
                      `;
                    }).join('')}
                  </tbody>
                </table>
              </div>
              ${pg.renderBar('adm-meetings')}
            </div>
          ` : emptyState(hasMF ? 'No matching meetings' : 'No meetings yet', hasMF ? 'Try clearing or adjusting the search, unit, or month filters.' : 'Schedule a meeting above and invite a unit or individual members.');

      bindMeetingRowActions(body);
      window.DS.initActionMenus(body);
      window.DS.bindPagination(body, (p) => {
        meetPage = p;
        renderMeetingsTable();
      });
    }

    // Full post-meeting attendance, clock-in/clock-out & understanding inspection modal
    const openMeetingReportsModal = (meetingId) => {
      const raw = list.find(x => x.id === meetingId);
      if (!raw) return;
      const m = window.DS.meeting(raw);
      const ph = window.DS.meetingPhase(m);
      const reports = att.filter(a => a.meeting_id === m.id);

      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">Attendance &amp; understanding reports</h2>
            <p class="muted small" style="margin:0"><b>${esc(m.title)}</b> · Scheduled ${fmtD((m.starts_at || '').slice(0, 10))} (${ph.schedStartHHMM} – ${ph.schedEndHHMM})</p>
          </div>
          <button type="button" class="btn sm ghost" id="mrm-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>

        ${reports.length ? `
          <div class="table-wrap" style="margin-bottom:16px">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Status</th>
                  <th>Clock-In → Clock-Out</th>
                  <th>Stayed Till Close</th>
                  <th>What They Understood</th>
                  <th>Score</th>
                  <th class="col-actions">Action</th>
                </tr>
              </thead>
              <tbody>
                ${reports.map(r => {
                  const who = pmap[r.user_id];
                  const st = (r.attended && r.clock_in) ? window.DS.calcClockStats(r.clock_in, r.clock_out, ph.schedStartHHMM) : null;
                  return `
                    <tr>
                      <td>
                        <div class="cell-user" style="min-width:165px">
                          <div class="cell-avatar">${esc(window.DS.getInitials(nameOf(who)))}</div>
                          <span class="cell-primary">${esc(nameOf(who))}</span>
                        </div>
                      </td>
                      <td class="col-nowrap">
                        ${!r.hasSubmittedReport
                          ? (r.attended ? '<span class="tag ok">Marked present</span>' : '<span class="tag muted-tag">Invited · No report</span>')
                          : (r.attended ? '<span class="tag ok">Attended</span>' : '<span class="tag alert">Absent</span>')}
                      </td>
                      <td class="col-nowrap">
                        ${r.clock_in || r.clock_out
                          ? `<div class="cell-stack">
                               <span class="cell-primary">${esc(r.clock_in || '—')} → ${esc(r.clock_out || '—')}${st?.durText ? ` (${esc(st.durText)})` : ''}</span>
                               ${st?.punctuality ? `<span class="tiny ${st.isLateEntry ? 'alert-text' : 'muted'}">${esc(st.punctuality)}</span>` : ''}
                             </div>`
                          : '<span class="muted small">—</span>'}
                      </td>
                      <td class="col-nowrap">
                        ${!r.hasSubmittedReport || !r.attended
                          ? '<span class="muted small">—</span>'
                          : (r.stayed_till_close === false ? '<span class="tag alert">Left early</span>' : '<span class="tag ok">Yes</span>')}
                      </td>
                      <td>
                        <div class="cell-snippet" style="max-width:260px" title="${esc(window.DS.plainText(r.understanding || r.absence_reason || r.rawNote || ''))}">
                          ${esc(window.DS.plainText(r.understanding || r.absence_reason || r.rawNote) || 'No written report yet')}
                        </div>
                      </td>
                      <td class="col-nowrap">
                        ${r.score != null ? `<span class="tag ok"><b>${r.score}/100</b></span>` : '<span class="tag muted-tag">Unscored</span>'}
                      </td>
                      <td class="col-actions">
                        ${r.hasSubmittedReport
                          ? `<button type="button" class="btn sm accent" data-score-mrep="${m.id}~${r.user_id}">${r.score != null ? 'Re-score' : 'Review & score'}</button>`
                          : '<span class="tiny muted">Waiting</span>'}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="empty" style="margin-bottom:16px"><div class="big">No attendance reports yet</div><div class="hint">Members will submit their clock-in, clock-out, and understanding summary once the meeting ends.</div></div>`}

        <div class="details-footer">
          <div class="details-footer-left">
            <button type="button" class="btn sm" id="mrm-manual-att">Manual attendance checklist</button>
          </div>
          <div class="details-footer-right">
            <button type="button" class="btn sm" id="mrm-done">Close</button>
          </div>
        </div>
      `, { wide: true });

      $('#mrm-close')?.addEventListener('click', window.DS.modal.close);
      $('#mrm-done')?.addEventListener('click', window.DS.modal.close);
      $('#mrm-manual-att')?.addEventListener('click', () => {
        window.DS.modal.close();
        attendanceModal(m.id, m.title, activePeople, att);
      });
      $$('[data-score-mrep]', $('#modal-box')).forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.scoreMrep;
          window.DS.modal.close();
          openReview('meeting', key);
        });
      });
    };

    function bindEvents() {
      const invitePicker = window.DS.bindMemberPicker(v, 'mt-invite');

      $$('[data-mfilter]', v).forEach(b => b.addEventListener('click', () => {
        meetFilter = b.dataset.mfilter;
        $$('[data-mfilter]', v).forEach(c => c.classList.toggle('active', c === b));
        meetPage = 1;
        renderMeetingsTable();
      }));
      $('#adm-mt-q', v)?.addEventListener('input', (e) => { meetQuery = e.target.value.toLowerCase().trim(); meetPage = 1; renderMeetingsTable(); });
      $('#adm-mt-unit', v)?.addEventListener('change', (e) => { meetUnit = e.target.value; meetPage = 1; renderMeetingsTable(); });
      $('#adm-mt-month', v)?.addEventListener('change', (e) => { meetMonth = e.target.value; meetPage = 1; renderMeetingsTable(); });
      $('#adm-mt-sort', v)?.addEventListener('change', (e) => { meetSort = e.target.value; meetPage = 1; renderMeetingsTable(); });
      $('#adm-mt-reset', v)?.addEventListener('click', () => {
        meetFilter = 'all'; meetQuery = ''; meetUnit = ''; meetMonth = ''; meetSort = 'newest'; meetPage = 1;
        if ($('#adm-mt-q', v)) $('#adm-mt-q', v).value = '';
        if ($('#adm-mt-unit', v)) $('#adm-mt-unit', v).value = '';
        if ($('#adm-mt-month', v)) $('#adm-mt-month', v).value = '';
        if ($('#adm-mt-sort', v)) $('#adm-mt-sort', v).value = 'newest';
        $$('[data-mfilter]', v).forEach(c => c.classList.toggle('active', c.dataset.mfilter === 'all'));
        renderMeetingsTable();
      });

      // Duration quick-chips auto-calculate end time from start time
      const startTimeInp = $('#mt-start-time', v);
      const endTimeInp = $('#mt-end-time', v);
      let activeDur = 60;

      $$('#mt-dur-chips [data-dur]', v).forEach(chip => {
        chip.addEventListener('click', () => {
          activeDur = Number(chip.dataset.dur) || 60;
          $$('#mt-dur-chips [data-dur]', v).forEach(c => c.classList.toggle('active', c === chip));
          if (startTimeInp && endTimeInp) {
            endTimeInp.value = addMinutesHHMM(startTimeInp.value, activeDur);
          }
        });
      });
      startTimeInp?.addEventListener('change', () => {
        if (endTimeInp && activeDur) {
          endTimeInp.value = addMinutesHHMM(startTimeInp.value, activeDur);
        }
      });

      $('#mt-unit')?.addEventListener('change', (e) => {
        const uid = e.target.value;
        const hint = $('#mt-invite-hint', v);
        if (!uid) {
          if (hint) hint.textContent = 'Select individual members or pick a unit above to pre-select its roster';
          return;
        }
        const unitMemIds = um.filter(m => m.unit_id === uid).map(m => m.user_id);
        invitePicker.setSelected(unitMemIds);
        if (hint) hint.textContent = `Pre-selected ${unitMemIds.length} member${unitMemIds.length === 1 ? '' : 's'} from unit`;
      });

      $('#nm-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#nm-error');
        const btn = $('#nm-submit');
        err.classList.add('hidden'); err.classList.remove('show');
        const title = $('#mt-title').value.trim();
        const dateVal = $('#mt-date').value;
        const startT = $('#mt-start-time').value;
        const endT = $('#mt-end-time').value;
        if (!title || !dateVal || !startT || !endT) {
          err.textContent = 'Meeting title, date, start time, and end time are all required.';
          err.classList.remove('hidden'); err.classList.add('show');
          return;
        }
        const startDateObj = new Date(`${dateVal}T${startT}`);
        let endDateObj = new Date(`${dateVal}T${endT}`);
        if (endDateObj <= startDateObj) {
          endDateObj = new Date(startDateObj.getTime() + 60 * 60 * 1000);
        }

        if (btn) { btn.disabled = true; btn.textContent = 'Scheduling…'; }
        const { data: created, error } = await sb.from('meetings').insert({
          title,
          description: $('#mt-desc').value.trim() || null,
          agenda: $('#mt-desc').value.trim() || null,
          meeting_date: dateVal,
          start_time: startT,
          end_time: endT,
          starts_at: startDateObj.toISOString(),
          ends_at: endDateObj.toISOString(),
          unit_id: $('#mt-unit').value || null,
          location: $('#mt-link').value.trim() || null,
          meet_link: $('#mt-link').value.trim() || null,
          organizer_id: S.user.id,
        }).select().single();
        if (error) {
          err.textContent = error.message; err.classList.remove('hidden'); err.classList.add('show');
          if (btn) { btn.disabled = false; btn.textContent = 'Schedule meeting & notify attendees'; }
          return;
        }
        const picked = invitePicker.getSelected();
        for (const uid of picked) { try { await sb.from('meeting_attendance').insert({ meeting_id: created.id, user_id: uid, attended: false }); } catch (e) { /* best-effort */ } }
        await audit('meeting_created', 'meetings:' + created.id, null, title);
        for (const uid of picked) await notifyUser(uid, 'meeting', 'New meeting: ' + title, `${fmtD(dateVal)} · ${startT} – ${endT}`, 'meetings');
        toast('✓ Meeting scheduled.');
        window.DS.navigate('meetings');
      });
    }

    function bindMeetingRowActions(scope) {
      $$('[data-inspect-reports]', scope).forEach(b => b.addEventListener('click', () => openMeetingReportsModal(b.dataset.inspectReports)));

      $$('[data-att]', scope).forEach(b => b.addEventListener('click', () => {
        const raw = list.find(x => x.id === b.dataset.att);
        attendanceModal(b.dataset.att, raw?.title || 'Meeting', activePeople, att);
      }));

      $$('[data-del-meeting]', scope).forEach(b => b.addEventListener('click', async () => {
        const raw = list.find(x => x.id === b.dataset.delMeeting);
        const ok = await window.DS.confirmModal({
          title: 'Delete meeting',
          message: `Permanently delete "${raw?.title || 'this meeting'}" and its attendance records?`,
          confirmLabel: 'Delete meeting',
          isAlert: true,
        });
        if (!ok) return;
        const { error } = await sb.from('meetings').delete().eq('id', b.dataset.delMeeting);
        if (error) return toast(error.message, true);
        await audit('meeting_deleted', 'meetings:' + b.dataset.delMeeting, raw?.title || null, null);
        toast('✓ Meeting deleted.');
        window.DS.navigate('meetings');
      }));

      $$('[data-notes]', scope).forEach(b => b.addEventListener('click', async () => {
        const raw = list.find(x => x.id === b.dataset.notes);
        const url = await window.DS.promptModal({
          title: 'Meeting notes link',
          subtitle: raw ? raw.title : '',
          label: 'Notes link (URL)',
          type: 'url',
          defaultValue: raw?.minutes || raw?.drive_notes_link || 'https://',
          placeholder: 'https://docs.google.com/…',
          confirmLabel: 'Save link',
        });
        if (!url) return;
        await sb.from('meetings').update({ minutes: url, drive_notes_link: url }).eq('id', b.dataset.notes);
        await audit('meeting_notes_updated', 'meetings:' + b.dataset.notes);
        toast('Notes link saved.');
        window.DS.navigate('meetings');
      }));

      $$('[data-view-meeting]', scope).forEach(b => b.addEventListener('click', () => {
        const raw = list.find(x => x.id === b.dataset.viewMeeting);
        if (!raw) return;
        const m = window.DS.meeting(raw);
        const ph = window.DS.meetingPhase(m);
        const reports = att.filter(a => a.meeting_id === m.id);
        const submitted = reports.filter(a => a.hasSubmittedReport).length;
        const yes = reports.filter(a => a.attended).length;
        window.DS.showDetailsModal({
          title: m.title,
          subtitle: `Meeting · ${fmtD((m.starts_at || '').slice(0, 10))} (${ph.schedStartHHMM} – ${ph.schedEndHHMM})`,
          iconHtml: IC.meeting,
          badgeHtml: `<span class="tag muted-tag">${esc(m.units?.name || 'Everyone')}</span>`,
          wide: true,
          rows: [
            { label: 'Title', value: m.title },
            { label: 'Starts', value: fmtDT(m.starts_at) },
            { label: 'Ends / expires', value: m.ends_at ? fmtDT(m.ends_at) : '—' },
            { label: 'Current state', value: ph.phase === 'live' ? 'Live now' : ph.phase === 'ended' ? 'Ended' : 'Upcoming' },
            { label: 'Target unit', value: m.units?.name || 'Everyone' },
            { label: 'Meeting link', isHtml: true, value: m.link ? `<a href="${esc(m.link)}" target="_blank" rel="noopener" style="word-break:break-all">${esc(m.link)} ↗</a>` : '<span class="muted">No link set</span>' },
            { label: 'Description / agenda', value: m.description || m.agenda || 'No agenda provided' },
            { label: 'Attendance & reports', value: `${submitted} post-meeting report(s) submitted · ${yes} attended` },
            { label: 'Drive notes link', isHtml: true, value: m.notes_link ? `<a href="${esc(m.notes_link)}" target="_blank" rel="noopener" style="word-break:break-all">${esc(m.notes_link)} ↗</a>` : '<span class="muted">None</span>' },
          ],
          actions: [
            { label: 'Delete meeting', className: 'alert', onClick: () => $('[data-del-meeting="' + m.id + '"]', scope)?.click() },
            { label: 'Post notes link', onClick: () => $('[data-notes="' + m.id + '"]', scope)?.click() },
            { label: `Inspect reports (${submitted})`, className: 'primary', onClick: () => openMeetingReportsModal(m.id) },
            m.link ? { label: 'Join link ↗', href: m.link } : null,
          ],
        });
      }));
    }

    bindEvents();
    renderMeetingsTable();
  };

  function attendanceModal(meetingId, meetingTitle, people, attRows = []) {
    const existingRows = (attRows || []).filter(a => a.meeting_id === meetingId);
    const alreadyAttended = existingRows.filter(a => a.attended).map(a => a.user_id);
    window.DS.modal.open(`
      <div class="modal-head">
        <div>
          <h2 style="margin:0 0 4px">Mark attendance</h2>
          <p class="muted small" style="margin:0">${esc(meetingTitle)} · Tick who attended</p>
        </div>
        <button type="button" class="btn sm ghost" id="at-close" aria-label="Close" style="padding:4px 8px">✕</button>
      </div>
      <form id="at-form" novalidate>
        <div class="field">
          ${window.DS.renderMemberPicker({ id: 'at-users', people, selectedIds: alreadyAttended })}
        </div>
        <div class="modal-actions">
          <button class="btn" type="button" id="at-cancel">Cancel</button>
          <button class="btn primary" type="submit" id="at-save">Save attendance</button>
        </div>
      </form>`);
    const picker = window.DS.bindMemberPicker(document, 'at-users');
    $('#at-close')?.addEventListener('click', window.DS.modal.close);
    $('#at-cancel')?.addEventListener('click', window.DS.modal.close);
    $('#at-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#at-save');
      if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
      const ids = picker.getSelected();
      const selSet = new Set(ids);
      for (const uid of ids) {
        const { error } = await sb.from('meeting_attendance').upsert({ meeting_id: meetingId, user_id: uid, attended: true }, { onConflict: 'meeting_id,user_id' });
        if (error) toast(error.message, true);
      }
      for (const row of existingRows) {
        if (row.attended && !selSet.has(row.user_id)) {
          await sb.from('meeting_attendance').update({ attended: false }).eq('id', row.id);
        }
      }
      await audit('attendance_marked', 'meeting_attendance:' + meetingId);
      window.DS.modal.close();
      toast(`✓ ${ids.length} marked as attending.`);
      window.DS.navigate('meetings');
    });
  }

  /* ============================================================
     IDEAS & PROBLEMS (admin)
     ============================================================ */
  window.renderIdeasAdmin = async function (v) {
    const people = await loadPeople();
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const { data } = await sb.from('weekly_feedback').select('*, periods:period_id(label)').order('created_at', { ascending: false });
    const list = data || [];
    const ideaPeriods = [...new Set(list.map(f => f.periods?.label).filter(Boolean))].sort().reverse();
    let ideasPage = 1;
    let ideasFilter = '';
    let ideasStatus = '';
    let ideasWho = '';
    let ideasSection = '';
    let ideasPeriod = '';
    let ideasQuery = '';
    let ideasSort = 'newest';

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>All submissions</h3>
            <p class="small muted" id="if-sub" style="margin-top:2px">${list.length} weekly idea${list.length === 1 ? '' : 's'} &amp; problem${list.length === 1 ? '' : 's'}</p>
          </div>
          <span class="tag muted-tag" id="if-pg-tag">Page 1 of 1</span>
        </div>

        <div class="record-filters">
          <input class="input rf-search" id="if-q" type="search" placeholder="Search title, description, member, or note…" aria-label="Search ideas and problems">
          <select class="input rf-select" id="if-filter" aria-label="Filter by type">
            <option value="">All types</option>
            <option value="idea">Ideas</option>
            <option value="problem">Problems</option>
            <option value="pending">Awaiting decision</option>
          </select>
          <select class="input rf-select" id="if-status" aria-label="Filter by status">
            <option value="">All statuses</option>
            ${FB_STATUS.map(s => `<option>${esc(s)}</option>`).join('')}
          </select>
          <select class="input rf-select" id="if-who" aria-label="Filter by member">
            <option value="">All members</option>
            ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
          </select>
          <select class="input rf-select" id="if-sec" aria-label="Filter by section">
            <option value="">All sections</option>
            ${SECTIONS.map(s => `<option>${esc(s)}</option>`).join('')}
          </select>
          <select class="input rf-select" id="if-period" aria-label="Filter by period">
            <option value="">All weeks</option>
            ${ideaPeriods.map(p => `<option>${esc(p)}</option>`).join('')}
          </select>
          <select class="input rf-select" id="if-sort" aria-label="Sort submissions">
            <option value="newest">Sort: Newest first</option>
            <option value="oldest">Sort: Oldest first</option>
          </select>
          <button type="button" class="btn sm ghost rf-reset hidden" id="if-reset">Reset</button>
        </div>

        <div id="adm-ideas-body"></div>
      </div>`;

    const openDecisionModal = async (fbId) => {
      const { data: f } = await sb.from('weekly_feedback').select('*').eq('id', fbId).single();
      if (!f) return toast('Submission not found.', true);
      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">${f.type === 'idea' ? 'Idea' : 'Problem'} decision</h2>
            <p class="muted small" style="margin:0">${esc(f.title || '')} · ${esc(f.section || 'No section')}</p>
          </div>
          <button type="button" class="btn sm ghost" id="dec-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <div class="card" style="padding:14px;margin-bottom:16px;background:var(--bg)"><div class="small">${window.DS.renderRichText(f.content || '')}</div></div>
        <form id="dec-form" novalidate>
          <div class="field"><label class="label" for="dec-status">Status</label>
            <select class="input" id="dec-status">${FB_STATUS.map(s => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="field"><label class="label" for="dec-note">Reason / note</label><textarea class="input" id="dec-note" placeholder="Explain the decision — the member sees this.">${esc(f.admin_note || '')}</textarea></div>
          <div class="modal-actions"><button class="btn" type="button" id="dec-cancel">Cancel</button><button class="btn primary" type="submit">Save decision</button></div>
        </form>`);
      $('#dec-close')?.addEventListener('click', window.DS.modal.close);
      $('#dec-cancel').addEventListener('click', window.DS.modal.close);
      $('#dec-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const st = $('#dec-status').value;
        const note = $('#dec-note').value.trim();
        if (st === 'Rejected' && !note) { toast('Add a reason when rejecting.', true); return; }
        const { error } = await sb.from('weekly_feedback').update({ status: st, admin_note: note || null, reviewed_by: S.user.id, reviewed_at: new Date().toISOString() }).eq('id', f.id);
        if (error) return toast(error.message, true);
        await audit('feedback_decision', 'weekly_feedback:' + f.id, f.status, st);
        await notifyUser(f.user_id, 'feedback_status', `${f.type === 'idea' ? 'Idea' : 'Problem'} ${st.toLowerCase()}`, note || null, 'ideas');
        window.DS.modal.close();
        toast('Decision saved.');
        window.DS.navigate('ideas');
      });
    };

    function renderView() {
      const body = $('#adm-ideas-body', v);
      if (!body) return;
      const hasIF = Boolean(ideasFilter || ideasStatus || ideasWho || ideasSection || ideasPeriod || ideasQuery || ideasSort !== 'newest');
      $('#if-reset', v)?.classList.toggle('hidden', !hasIF);

      const filtered = list.filter(f => {
        if (ideasFilter === 'pending' && !['Submitted', 'Open'].includes(f.status)) return false;
        if (ideasFilter && ideasFilter !== 'pending' && f.type !== ideasFilter) return false;
        if (ideasStatus && f.status !== ideasStatus) return false;
        if (ideasWho && f.user_id !== ideasWho) return false;
        if (ideasSection && (f.section || '') !== ideasSection) return false;
        if (ideasPeriod && (f.periods?.label || '') !== ideasPeriod) return false;
        if (ideasQuery) {
          const hay = `${f.title || ''} ${f.content || ''} ${nameOf(pmap[f.user_id])} ${f.section || ''} ${f.admin_note || ''}`.toLowerCase();
          if (!hay.includes(ideasQuery)) return false;
        }
        return true;
      }).sort((a, b) => ideasSort === 'oldest'
        ? String(a.created_at || '').localeCompare(String(b.created_at || ''))
        : String(b.created_at || '').localeCompare(String(a.created_at || ''))
      );

      const pg = window.DS.paginate(filtered, ideasPage, 10, 'adm-ideas');
      const pgTag = $('#if-pg-tag', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
      const subEl = $('#if-sub', v);
      if (subEl) {
        subEl.textContent = (ideasFilter || ideasStatus || ideasWho || ideasSection || ideasPeriod || ideasQuery)
          ? `Showing ${filtered.length} matching submission${filtered.length === 1 ? '' : 's'} of ${list.length}`
          : `${list.length} weekly idea${list.length === 1 ? '' : 's'} & problem${list.length === 1 ? '' : 's'}`;
      }

      body.innerHTML = pg.items.length ? `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>Type &amp; Title</th>
                  <th>Member</th>
                  <th>Section</th>
                  <th>Period</th>
                  <th>Severity</th>
                  <th>Status</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pg.items.map(f => {
                  const who = pmap[f.user_id];
                  const actions = [
                    { label: 'View details', icon: IC.eye, attrs: `data-view-fb="${f.id}"` },
                    { label: 'Make decision', icon: IC.edit, attrs: `data-dec="${f.id}"` },
                  ];
                  return `
                    <tr>
                      <td>
                        <div class="cell-stack">
                          <div class="cell-tags">
                            <span class="tag ${f.type === 'idea' ? 'brand' : 'alert'}">${f.type === 'idea' ? 'Idea' : 'Problem'}</span>
                            <span class="cell-primary">${esc(f.title || 'Untitled')}</span>
                          </div>
                          ${f.content ? `<span class="cell-snippet" title="${esc(window.DS.plainText(f.content))}">${esc(window.DS.plainText(f.content))}</span>` : ''}
                        </div>
                      </td>
                      <td class="col-nowrap"><b>${esc(nameOf(who))}</b></td>
                      <td class="col-nowrap"><span class="tag muted-tag">${esc(f.section || 'General')}</span></td>
                      <td class="col-nowrap">${esc(f.periods?.label || '—')}</td>
                      <td class="col-nowrap">${f.severity ? `<span class="tag ${f.severity === 'Critical' || f.severity === 'High' ? 'alert' : 'muted-tag'}">${esc(f.severity)}</span>` : '<span class="muted">—</span>'}</td>
                      <td class="col-nowrap">${statusTag(f.status)}</td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          <button type="button" class="btn sm ghost" data-view-fb="${f.id}">View</button>
                          <button type="button" class="btn sm primary" data-dec="${f.id}">Decide</button>
                          ${window.DS.renderActionMenu(actions)}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${pg.renderBar('adm-ideas')}
        </div>
      ` : emptyState(hasIF ? 'No matching submissions' : 'Nothing submitted yet', hasIF ? 'Try clearing or adjusting the search and filters above.' : 'Members submit one idea and one problem each week. They land here.');

      $$('[data-view-fb]', body).forEach(b => b.addEventListener('click', () => {
        const f = list.find(x => x.id === b.dataset.viewFb);
        if (!f) return;
        window.DS.showDetailsModal({
          title: `${f.type === 'idea' ? 'Idea' : 'Problem'}: ${f.title || 'Untitled'}`,
          subtitle: `Submitted by ${nameOf(pmap[f.user_id])} · ${f.periods?.label || 'Current period'}`,
          iconHtml: IC.bulb,
          badgeHtml: statusTag(f.status),
          wide: true,
          rows: [
            { label: 'Type', value: f.type === 'idea' ? 'Weekly Idea' : 'Weekly Problem' },
            { label: 'Title', value: f.title || 'Untitled' },
            { label: 'Submitted by', value: nameOf(pmap[f.user_id]) },
            { label: 'Section / Unit', value: f.section || 'General' },
            { label: 'Severity', value: f.severity || 'Normal' },
            { label: 'Full description', value: f.content || 'No details provided' },
            { label: 'Current status', isHtml: true, value: statusTag(f.status) },
            { label: 'Admin review note', value: f.admin_note || 'No notes yet' },
            { label: 'Submitted on', value: fmtDT(f.created_at) },
          ],
          actions: [
            { label: 'Make decision', className: 'primary', onClick: () => openDecisionModal(f.id) },
          ],
        });
      }));
      $$('[data-dec]', body).forEach(b => b.addEventListener('click', () => openDecisionModal(b.dataset.dec)));
      window.DS.initActionMenus(body);
      window.DS.bindPagination(body, (p) => { ideasPage = p; renderView(); });
    }

    $('#if-q', v)?.addEventListener('input', (e) => { ideasQuery = e.target.value.toLowerCase().trim(); ideasPage = 1; renderView(); });
    $('#if-filter', v)?.addEventListener('change', (e) => { ideasFilter = e.target.value; ideasPage = 1; renderView(); });
    $('#if-status', v)?.addEventListener('change', (e) => { ideasStatus = e.target.value; ideasPage = 1; renderView(); });
    $('#if-who', v)?.addEventListener('change', (e) => { ideasWho = e.target.value; ideasPage = 1; renderView(); });
    $('#if-sec', v)?.addEventListener('change', (e) => { ideasSection = e.target.value; ideasPage = 1; renderView(); });
    $('#if-period', v)?.addEventListener('change', (e) => { ideasPeriod = e.target.value; ideasPage = 1; renderView(); });
    $('#if-sort', v)?.addEventListener('change', (e) => { ideasSort = e.target.value; ideasPage = 1; renderView(); });
    $('#if-reset', v)?.addEventListener('click', () => {
      ideasFilter = ''; ideasStatus = ''; ideasWho = ''; ideasSection = ''; ideasPeriod = ''; ideasQuery = ''; ideasSort = 'newest'; ideasPage = 1;
      ['#if-q', '#if-filter', '#if-status', '#if-who', '#if-sec', '#if-period'].forEach(sel => { if ($(sel, v)) $(sel, v).value = ''; });
      if ($('#if-sort', v)) $('#if-sort', v).value = 'newest';
      renderView();
    });

    renderView();
  };

  /* ============================================================
     SCORES & PERIODS (admin)
     ============================================================ */
  window.renderScoresAdmin = async function (v) {
    await window.DS.ensureActivePeriods();
    const people = await loadPeople();
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const [{ data: criteria }, { data: periods }, { data: weekly }, { data: monthly }, { data: auditRows }] = await Promise.all([
      sb.from('score_criteria').select('*').order('weight', { ascending: false }),
      sb.from('periods').select('*').order('start_date', { ascending: false }),
      sb.from('weekly_scores').select('*, periods:period_id(label,type,locked)').order('scored_at', { ascending: false }).limit(500),
      sb.from('monthly_scores').select('*, periods:period_id(label,type,locked)').order('scored_at', { ascending: false }).limit(300),
      sb.from('audit_log').select('*, profiles:actor_id(full_name)').order('created_at', { ascending: false }).limit(300),
    ]);

    const allPeriods = periods || [];
    const allWeekly = weekly || [];
    const allMonthly = monthly || [];
    const allAudits = auditRows || [];
    const weeklyPeriods = allPeriods.filter(p => p.type === 'weekly');
    const monthlyPeriods = allPeriods.filter(p => p.type === 'monthly');
    const activePeriod = weeklyPeriods.find(p => !p.locked) || weeklyPeriods[0];

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Category weights</h3>
            <p class="small muted" style="margin-top:2px">Weighted performance evaluation criteria</p>
          </div>
          <span class="tag muted-tag">Must total 100</span>
        </div>
        <div class="row-list" id="wt-list" style="margin-bottom:14px">
          ${(criteria || []).map(c => `
            <div class="row">
              <div class="row-main"><div class="t">${esc(c.label)}</div><div class="s">Scored 0–${c.max_points} by the admin</div></div>
              <input class="input" style="width:96px;min-height:38px;text-align:right;font-variant-numeric:tabular-nums" type="number" min="0" max="100" data-crit="${c.key}" value="${c.weight}" aria-label="${esc(c.label)} weight">
            </div>`).join('')}
        </div>
        <div class="error-box hidden" id="wt-error" style="margin:14px 0"></div>
        <button class="btn primary" id="wt-save">Save weights</button>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Periods</h3>
            <p class="small muted" style="margin-top:2px">Weekly and monthly reporting cycles</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="tag muted-tag" id="pr-pg-tag">Page 1 of 1</span>
            <button class="btn primary sm" id="new-period">+ New period</button>
          </div>
        </div>
        ${allPeriods.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="pr-q" type="search" placeholder="Search period label (e.g. 2026-W52)…" aria-label="Search periods">
            <select class="input rf-select" id="pr-type" aria-label="Filter by cycle type">
              <option value="">All cycle types</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
            <select class="input rf-select" id="pr-state" aria-label="Filter by state">
              <option value="">All states</option>
              <option value="open">Open</option>
              <option value="locked">Locked</option>
            </select>
            <select class="input rf-select" id="pr-sort" aria-label="Sort periods">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
            </select>
          </div>
          <div id="adm-periods-body"></div>
        ` : emptyState('No periods yet', 'Create a weekly period so reports and scores have somewhere to land.')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Enter a weekly score</h3>
            <p class="small muted" style="margin-top:2px">Evaluate member criteria for an active weekly period</p>
          </div>
          ${activePeriod ? `<span class="tag ${activePeriod.locked ? 'muted-tag' : 'ok'}">${esc(activePeriod.label)}${activePeriod.locked ? ' · locked' : ''}</span>` : ''}
        </div>
        ${activePeriod ? `
        ${activePeriod.locked ? `<div class="error-box" style="margin-bottom:16px">This period is locked. Reopen it before editing scores.</div>` : ''}
        <form id="ws-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="ws-period">Period</label>
              <select class="input" id="ws-period" ${activePeriod.locked ? 'disabled' : ''}>${weeklyPeriods.map(p => `<option value="${p.id}" ${p.id === activePeriod.id ? 'selected' : ''}>${esc(p.label)}${p.locked ? ' (locked)' : ''}</option>`).join('')}</select></div>
            <div class="field"><label class="label" for="ws-user">Member</label>
              <select class="input" id="ws-user" ${activePeriod.locked ? 'disabled' : ''}>${people.filter(p => p.active !== false).map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}</select></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:0 16px">
            ${(criteria || []).map(c => `<div class="field"><label class="label" for="ws-${c.key}">${esc(c.label)} (0–${c.max_points})</label>
              <input class="input" id="ws-${c.key}" type="number" min="0" max="${c.max_points}" step="1" inputmode="numeric" placeholder="—" ${activePeriod.locked ? 'disabled' : ''}></div>`).join('')}
          </div>
          <div class="field"><label class="label" for="ws-note">Evaluation note / feedback</label><textarea class="input" id="ws-note" style="min-height:76px" placeholder="Optional context or key strengths" ${activePeriod.locked ? 'disabled' : ''}></textarea></div>
          <div class="error-box hidden" id="ws-error" style="margin-bottom:14px"></div>
          <button class="btn primary" type="submit" ${activePeriod.locked ? 'disabled' : ''}>Save weekly score</button>
          <p class="tiny muted" style="margin-top:10px">Every criterion field starts empty. The weighted total is computed for you — nothing is suggested.</p>
        </form>` : emptyState('No weekly period', 'Create a weekly period first.')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Weekly scores</h3>
            <p class="small muted" id="adm-ws-sub" style="margin-top:2px">Calculated performance reviews for each member</p>
          </div>
          <span class="tag muted-tag" id="adm-ws-pg">${allWeekly.length} recorded</span>
        </div>
        ${allWeekly.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-ws-q" type="search" placeholder="Search member, period, or evaluation note…" aria-label="Search weekly scores">
            <select class="input rf-select" id="adm-ws-who" aria-label="Filter by member">
              <option value="">All members</option>
              ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-ws-period" aria-label="Filter by period">
              <option value="">All periods</option>
              ${weeklyPeriods.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-ws-sort" aria-label="Sort weekly scores">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="score_desc">Sort: Highest score</option>
              <option value="score_asc">Sort: Lowest score</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="adm-ws-reset">Reset</button>
          </div>
          <div id="adm-wscores-body"></div>
        ` : emptyState('No weekly scores yet', 'Scores appear here once you enter them above.')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Monthly scores</h3>
            <p class="small muted" style="margin-top:2px">End of month cumulative evaluations</p>
          </div>
          <span class="tag muted-tag" id="adm-ms-pg">${allMonthly.length} recorded</span>
        </div>
        ${allMonthly.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-ms-q" type="search" placeholder="Search member or month…" aria-label="Search monthly scores">
            <select class="input rf-select" id="adm-ms-who" aria-label="Filter by member">
              <option value="">All members</option>
              ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-ms-period" aria-label="Filter by month">
              <option value="">All months</option>
              ${monthlyPeriods.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-ms-sort" aria-label="Sort monthly scores">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="score_desc">Sort: Highest score</option>
              <option value="score_asc">Sort: Lowest score</option>
            </select>
          </div>
          <div id="adm-mscores-body"></div>
        ` : emptyState('No monthly scores yet', 'Monthly rollups appear when a month period is scored.')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Audit log</h3>
            <p class="small muted" id="adm-au-sub" style="margin-top:2px">Activity record of administrative and system actions</p>
          </div>
          <span class="tag muted-tag" id="adm-au-pg">${allAudits.length} recorded</span>
        </div>
        ${allAudits.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-au-q" type="search" placeholder="Search action, actor, target, or value…" aria-label="Search audit log">
            <select class="input rf-select" id="adm-au-actor" aria-label="Filter by actor">
              <option value="">All actors</option>
              ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-au-sort" aria-label="Sort audit log">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="adm-au-reset">Reset</button>
          </div>
          <div id="adm-audit-body"></div>
        ` : emptyState('No changes recorded yet', 'Score edits, locks and user changes are logged here.')}
      </div>`;

    $('#wt-save').addEventListener('click', async () => {
      const err = $('#wt-error');
      err.classList.remove('show');
      const vals = $$('[data-crit]', v).map(i => ({ key: i.dataset.crit, weight: Number(i.value) }));
      const total = vals.reduce((a, b) => a + (b.weight || 0), 0);
      if (total !== 100) { err.textContent = `Weights must total 100. Currently ${total}.`; err.classList.add('show'); return; }
      for (const c of vals) await sb.from('score_criteria').update({ weight: c.weight }).eq('key', c.key);
      await audit('weights_updated', 'score_criteria', null, total);
      toast('Weights saved.');
    });

    $('#new-period').addEventListener('click', () => {
      window.DS.modal.open(`
        <div class="modal-head">
          <div>
            <h2 style="margin:0 0 4px">New period</h2>
            <p class="small muted" style="margin:0">Create a weekly or monthly scoring period.</p>
          </div>
          <button type="button" class="btn sm ghost" id="np-close" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="np-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="np-type">Type</label><select class="input" id="np-type"><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></div>
            <div class="field"><label class="label" for="np-label">Label</label><input class="input" id="np-label" required placeholder="2026-W48"></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="np-start">Start date</label><input class="input" id="np-start" type="date" required></div>
            <div class="field"><label class="label" for="np-end">End date</label><input class="input" id="np-end" type="date" required></div>
          </div>
          <div class="modal-actions"><button class="btn" type="button" id="np-cancel">Cancel</button><button class="btn primary" type="submit">Create period</button></div>
        </form>`);
      $('#np-close')?.addEventListener('click', window.DS.modal.close);
      $('#np-cancel').addEventListener('click', window.DS.modal.close);
      $('#np-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const { error } = await sb.from('periods').insert({
          type: $('#np-type').value, label: $('#np-label').value.trim(),
          start_date: $('#np-start').value, end_date: $('#np-end').value,
        });
        if (error) return toast(error.message, true);
        await audit('period_created', 'periods:' + $('#np-label').value);
        window.DS.modal.close();
        toast('Period created.');
        window.DS.navigate('scores');
      });
    });

    if (allPeriods.length) {
      let prPage = 1, prQ = '', prType = '', prState = '', prSort = 'newest';
      const renderPeriodsBody = () => {
        const body = $('#adm-periods-body', v);
        if (!body) return;
        const filtered = allPeriods.filter(p => {
          if (prType && p.type !== prType) return false;
          if (prState === 'locked' && !p.locked) return false;
          if (prState === 'open' && p.locked) return false;
          if (prQ && !(p.label || '').toLowerCase().includes(prQ)) return false;
          return true;
        }).sort((a, b) => prSort === 'oldest'
          ? String(a.start_date || '').localeCompare(String(b.start_date || ''))
          : String(b.start_date || '').localeCompare(String(a.start_date || ''))
        );
        const pg = window.DS.paginate(filtered, prPage, 10, 'adm-periods');
        const pgTag = $('#pr-pg-tag', v);
        if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds ds-compact">
                <thead>
                  <tr>
                    <th>Period Label</th>
                    <th>Cycle Type</th>
                    <th>Date Range</th>
                    <th>State</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(p => `
                    <tr>
                      <td class="col-nowrap"><span class="cell-primary">${esc(p.label)}</span></td>
                      <td class="col-nowrap"><span class="tag muted-tag">${p.type === 'weekly' ? 'Weekly' : 'Monthly'}</span></td>
                      <td class="col-nowrap">${fmtD(p.start_date)} → ${fmtD(p.end_date)}</td>
                      <td class="col-nowrap">${p.locked ? '<span class="tag muted-tag">Locked</span>' : '<span class="tag ok">Open</span>'}</td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          ${p.locked
                            ? `<button class="btn sm" data-unlock="${p.id}" data-label="${esc(p.label)}">Reopen</button>`
                            : `<button class="btn sm ghost" data-lock="${p.id}" data-label="${esc(p.label)}">Lock</button>`}
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-periods')}
          </div>
        ` : `<div class="empty"><div class="hint">No periods match your filter.</div></div>`;
        $$('[data-lock]', body).forEach(b => b.addEventListener('click', async () => {
          const ok = await window.DS.confirmModal({
            title: `Lock ${b.dataset.label}`,
            message: 'Scores in this period become read-only until an admin reopens it. Lock this period now?',
            confirmLabel: 'Lock period',
          });
          if (!ok) return;
          const { error } = await sb.from('periods').update({ locked: true, locked_by: S.user.id, locked_at: new Date().toISOString() }).eq('id', b.dataset.lock);
          if (error) return toast(error.message, true);
          await audit('period_locked', 'periods:' + b.dataset.lock, 'open', 'locked');
          toast('Period locked.');
          window.DS.navigate('scores');
        }));
        $$('[data-unlock]', body).forEach(b => b.addEventListener('click', async () => {
          const { error } = await sb.from('periods').update({ locked: false, locked_by: null, locked_at: null }).eq('id', b.dataset.unlock);
          if (error) return toast(error.message, true);
          await audit('period_reopened', 'periods:' + b.dataset.unlock, 'locked', 'open');
          toast('Period reopened.');
          window.DS.navigate('scores');
        }));
        window.DS.bindPagination(body, (p) => { prPage = p; renderPeriodsBody(); });
      };
      $('#pr-q', v)?.addEventListener('input', (e) => { prQ = e.target.value.toLowerCase().trim(); prPage = 1; renderPeriodsBody(); });
      $('#pr-type', v)?.addEventListener('change', (e) => { prType = e.target.value; prPage = 1; renderPeriodsBody(); });
      $('#pr-state', v)?.addEventListener('change', (e) => { prState = e.target.value; prPage = 1; renderPeriodsBody(); });
      $('#pr-sort', v)?.addEventListener('change', (e) => { prSort = e.target.value; prPage = 1; renderPeriodsBody(); });
      renderPeriodsBody();
    }

    $('#ws-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#ws-error');
      err.classList.remove('show');
      const periodId = $('#ws-period').value;
      const userId = $('#ws-user').value;
      const crit = {};
      for (const c of (criteria || [])) {
        const raw = ($(`#ws-${c.key}`)?.value || '').trim();
        if (raw === '') continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > c.max_points) {
          err.textContent = `${c.label} must be between 0 and ${c.max_points}.`;
          err.classList.add('show');
          return;
        }
        crit[c.key] = n;
      }
      if (!Object.keys(crit).length) { err.textContent = 'Enter at least one criterion score.'; err.classList.add('show'); return; }
      const { error } = await sb.from('weekly_scores').upsert({
        period_id: periodId, user_id: userId, criterion_scores: crit,
        note: $('#ws-note').value.trim() || null, scored_by: S.user.id, scored_at: new Date().toISOString(),
      }, { onConflict: 'period_id,user_id' });
      if (error) { err.textContent = error.message; err.classList.add('show'); return; }
      await audit('weekly_score_saved', 'weekly_scores:' + periodId + ':' + userId, null, JSON.stringify(crit));
      await notifyUser(userId, 'score', 'New weekly score posted', 'Your score sheet has been updated.', 'scores');
      window.DS.loadNotifBadge();
      toast('Weekly score saved.');
      window.DS.navigate('scores');
    });

    if (allWeekly.length) {
      let wsPage = 1, wsQ = '', wsWho = '', wsPer = '', wsSort = 'newest';
      const renderWscoresBody = () => {
        const body = $('#adm-wscores-body', v);
        if (!body) return;
        const hasF = Boolean(wsQ || wsWho || wsPer || wsSort !== 'newest');
        $('#adm-ws-reset', v)?.classList.toggle('hidden', !hasF);
        const filtered = allWeekly.filter(s => {
          if (wsWho && s.user_id !== wsWho) return false;
          if (wsPer && s.period_id !== wsPer) return false;
          if (wsQ) {
            const hay = `${nameOf(pmap[s.user_id])} ${pmap[s.user_id]?.email || ''} ${s.periods?.label || ''} ${s.note || ''}`.toLowerCase();
            if (!hay.includes(wsQ)) return false;
          }
          return true;
        }).sort((a, b) => {
          const va = Number(a.manual_override ?? a.weighted_total ?? 0);
          const vb = Number(b.manual_override ?? b.weighted_total ?? 0);
          if (wsSort === 'oldest') return String(a.scored_at || '').localeCompare(String(b.scored_at || ''));
          if (wsSort === 'score_desc') return vb - va;
          if (wsSort === 'score_asc') return va - vb;
          return String(b.scored_at || '').localeCompare(String(a.scored_at || ''));
        });
        const pg = window.DS.paginate(filtered, wsPage, 10, 'adm-wscores');
        const pgEl = $('#adm-ws-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Period</th>
                    <th>Score</th>
                    <th>Period State</th>
                    <th>Evaluation Note</th>
                    <th>Scored At</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(s => {
                    const person = pmap[s.user_id];
                    const initials = window.DS.getInitials(nameOf(person));
                    const val = s.manual_override ?? s.weighted_total;
                    return `
                      <tr>
                        <td>
                          <div class="cell-user">
                            <div class="cell-avatar">${esc(initials)}</div>
                            <div class="cell-stack">
                              <span class="cell-primary">${esc(nameOf(person))}</span>
                              <span class="cell-secondary">${esc(person?.email || '—')}</span>
                            </div>
                          </div>
                        </td>
                        <td class="col-nowrap"><b>${esc(s.periods?.label || '—')}</b></td>
                        <td class="col-nowrap"><span class="tag ok"><b>${val}/100</b></span></td>
                        <td class="col-nowrap">${s.periods?.locked ? '<span class="tag muted-tag">Locked</span>' : '<span class="tag ok">Open</span>'}</td>
                        <td><div class="cell-snippet">${esc(window.DS.plainText(s.note) || '—')}</div></td>
                        <td class="col-nowrap"><span class="cell-secondary">${fmtDT(s.scored_at)}</span></td>
                        <td class="col-actions"><div class="cell-actions"><button type="button" class="btn sm" data-view-wscore="${s.id}">View</button></div></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-wscores')}
          </div>
        ` : `<div class="empty"><div class="hint">No weekly scores match your filter.</div></div>`;
        $$('[data-view-wscore]', body).forEach(b => b.addEventListener('click', () => {
          const s = allWeekly.find(x => x.id === b.dataset.viewWscore);
          if (!s) return;
          const person = pmap[s.user_id];
          const val = s.manual_override ?? s.weighted_total;
          const rows = [
            { label: 'Member name', value: nameOf(person) },
            { label: 'Period label', value: s.periods?.label || '—' },
            { label: 'Weighted total', isHtml: true, value: `<span class="tag ok"><b>${val}/100</b></span>` },
            { label: 'Period state', value: s.periods?.locked ? 'Locked' : 'Open' },
            { label: 'Scored at', value: fmtDT(s.scored_at) },
            { label: 'Evaluation note', value: s.note || 'No note added' },
          ];
          if (s.criterion_scores && Object.keys(s.criterion_scores).length) {
            rows.push({
              label: 'Criteria breakdown',
              isHtml: true,
              value: `<div style="display:flex;flex-direction:column;gap:4px">${Object.entries(s.criterion_scores).map(([k, pts]) => `<div><b>${esc(k)}:</b> ${pts} pts</div>`).join('')}</div>`,
            });
          }
          window.DS.showDetailsModal({
            title: `Weekly score · ${nameOf(person)}`,
            subtitle: `Period ${s.periods?.label || ''}`,
            avatarInitials: window.DS.getInitials(nameOf(person)),
            badgeHtml: `<span class="tag ok"><b>${val}/100</b></span>`,
            rows,
          });
        }));
        window.DS.bindPagination(body, (p) => { wsPage = p; renderWscoresBody(); });
      };
      $('#adm-ws-q', v)?.addEventListener('input', (e) => { wsQ = e.target.value.toLowerCase().trim(); wsPage = 1; renderWscoresBody(); });
      $('#adm-ws-who', v)?.addEventListener('change', (e) => { wsWho = e.target.value; wsPage = 1; renderWscoresBody(); });
      $('#adm-ws-period', v)?.addEventListener('change', (e) => { wsPer = e.target.value; wsPage = 1; renderWscoresBody(); });
      $('#adm-ws-sort', v)?.addEventListener('change', (e) => { wsSort = e.target.value; wsPage = 1; renderWscoresBody(); });
      $('#adm-ws-reset', v)?.addEventListener('click', () => {
        wsQ = ''; wsWho = ''; wsPer = ''; wsSort = 'newest'; wsPage = 1;
        ['#adm-ws-q', '#adm-ws-who', '#adm-ws-period'].forEach(sel => { if ($(sel, v)) $(sel, v).value = ''; });
        if ($('#adm-ws-sort', v)) $('#adm-ws-sort', v).value = 'newest';
        renderWscoresBody();
      });
      renderWscoresBody();
    }

    if (allMonthly.length) {
      let msPage = 1, msQ = '', msWho = '', msPer = '', msSort = 'newest';
      const renderMscoresBody = () => {
        const body = $('#adm-mscores-body', v);
        if (!body) return;
        const filtered = allMonthly.filter(m => {
          if (msWho && m.user_id !== msWho) return false;
          if (msPer && m.period_id !== msPer) return false;
          if (msQ) {
            const hay = `${nameOf(pmap[m.user_id])} ${m.periods?.label || ''}`.toLowerCase();
            if (!hay.includes(msQ)) return false;
          }
          return true;
        }).sort((a, b) => {
          const va = Number(a.final_score ?? a.weekly_avg ?? 0);
          const vb = Number(b.final_score ?? b.weekly_avg ?? 0);
          if (msSort === 'oldest') return String(a.scored_at || '').localeCompare(String(b.scored_at || ''));
          if (msSort === 'score_desc') return vb - va;
          if (msSort === 'score_asc') return va - vb;
          return String(b.scored_at || '').localeCompare(String(a.scored_at || ''));
        });
        const pg = window.DS.paginate(filtered, msPage, 10, 'adm-mscores');
        const pgEl = $('#adm-ms-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Month Period</th>
                    <th>Weekly Average</th>
                    <th>Final Score</th>
                    <th>State</th>
                    <th>Scored At</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(m => {
                    const person = pmap[m.user_id];
                    const initials = window.DS.getInitials(nameOf(person));
                    const val = m.final_score ?? m.weekly_avg;
                    return `
                      <tr>
                        <td>
                          <div class="cell-user">
                            <div class="cell-avatar">${esc(initials)}</div>
                            <span class="cell-primary">${esc(nameOf(person))}</span>
                          </div>
                        </td>
                        <td class="col-nowrap"><b>${esc(m.periods?.label || '—')}</b></td>
                        <td class="col-nowrap">${m.weekly_avg != null ? Math.round(m.weekly_avg) + '%' : '—'}</td>
                        <td class="col-nowrap"><span class="tag ok"><b>${val != null ? Math.round(val) + '/100' : '—'}</b></span></td>
                        <td class="col-nowrap">${m.periods?.locked ? '<span class="tag muted-tag">Locked</span>' : '<span class="tag ok">Open</span>'}</td>
                        <td class="col-nowrap"><span class="cell-secondary">${fmtDT(m.scored_at)}</span></td>
                        <td class="col-actions"><button type="button" class="btn sm" data-view-mscore="${m.id}">View</button></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-mscores')}
          </div>
        ` : `<div class="empty"><div class="hint">No monthly scores match your filter.</div></div>`;
        $$('[data-view-mscore]', body).forEach(b => b.addEventListener('click', () => {
          const m = allMonthly.find(x => x.id === b.dataset.viewMscore);
          if (!m) return;
          const person = pmap[m.user_id];
          const val = m.final_score ?? m.weekly_avg;
          window.DS.showDetailsModal({
            title: `Monthly score · ${nameOf(person)}`,
            subtitle: `Period ${m.periods?.label || ''}`,
            avatarInitials: window.DS.getInitials(nameOf(person)),
            badgeHtml: `<span class="tag ok"><b>${val != null ? Math.round(val) + '/100' : '—'}</b></span>`,
            rows: [
              { label: 'Member name', value: nameOf(person) },
              { label: 'Month period', value: m.periods?.label || '—' },
              { label: 'Weekly average', value: m.weekly_avg != null ? `${Math.round(m.weekly_avg)}%` : '—' },
              { label: 'Final monthly score', value: m.final_score != null ? `${m.final_score}/100` : '—' },
              { label: 'Period state', value: m.periods?.locked ? 'Locked' : 'Open' },
              { label: 'Scored at', value: fmtDT(m.scored_at) },
            ],
          });
        }));
        window.DS.bindPagination(body, (p) => { msPage = p; renderMscoresBody(); });
      };
      $('#adm-ms-q', v)?.addEventListener('input', (e) => { msQ = e.target.value.toLowerCase().trim(); msPage = 1; renderMscoresBody(); });
      $('#adm-ms-who', v)?.addEventListener('change', (e) => { msWho = e.target.value; msPage = 1; renderMscoresBody(); });
      $('#adm-ms-period', v)?.addEventListener('change', (e) => { msPer = e.target.value; msPage = 1; renderMscoresBody(); });
      $('#adm-ms-sort', v)?.addEventListener('change', (e) => { msSort = e.target.value; msPage = 1; renderMscoresBody(); });
      renderMscoresBody();
    }

    if (allAudits.length) {
      let auPage = 1, auQ = '', auActor = '', auSort = 'newest';
      const renderAuditBody = () => {
        const body = $('#adm-audit-body', v);
        if (!body) return;
        const hasF = Boolean(auQ || auActor || auSort !== 'newest');
        $('#adm-au-reset', v)?.classList.toggle('hidden', !hasF);
        const filtered = allAudits.filter(a => {
          if (auActor && a.actor_id !== auActor) return false;
          if (auQ) {
            const hay = `${a.action || ''} ${nameOf(a.profiles)} ${a.target || ''} ${a.old_value || ''} ${a.new_value || ''}`.toLowerCase();
            if (!hay.includes(auQ)) return false;
          }
          return true;
        }).sort((a, b) => auSort === 'oldest'
          ? String(a.created_at || '').localeCompare(String(b.created_at || ''))
          : String(b.created_at || '').localeCompare(String(a.created_at || ''))
        );
        const pg = window.DS.paginate(filtered, auPage, 10, 'adm-audit');
        const pgEl = $('#adm-au-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds ds-wide">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Target</th>
                    <th>Change</th>
                    <th>Timestamp</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(a => {
                    const actNice = (a.action || 'action').replace(/_/g, ' ');
                    const actTitle = actNice.charAt(0).toUpperCase() + actNice.slice(1);
                    const hasDiff = a.old_value || a.new_value;
                    return `
                      <tr>
                        <td class="col-nowrap">
                          <div class="cell-stack">
                            <span class="cell-primary">${esc(actTitle)}</span>
                            <span class="cell-secondary">${esc(a.action)}</span>
                          </div>
                        </td>
                        <td class="col-nowrap"><b>${esc(nameOf(a.profiles))}</b></td>
                        <td class="col-nowrap">${a.target ? `<code class="mono-id">${esc(a.target)}</code>` : '<span class="muted">—</span>'}</td>
                        <td>
                          ${hasDiff
                            ? `<div class="cell-snippet">${esc(a.old_value || 'None')} → ${esc(a.new_value || 'None')}</div>`
                            : '<span class="muted small">—</span>'}
                        </td>
                        <td class="col-nowrap"><span class="cell-secondary">${fmtDT(a.created_at)}</span></td>
                        <td class="col-actions"><button type="button" class="btn sm ghost" data-view-audit="${a.id}">View</button></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-audit')}
          </div>
        ` : `<div class="empty"><div class="hint">No audit entries match your filter.</div></div>`;
        $$('[data-view-audit]', body).forEach(b => b.addEventListener('click', () => {
          const a = allAudits.find(x => String(x.id) === String(b.dataset.viewAudit));
          if (!a) return;
          const actNice = (a.action || 'action').replace(/_/g, ' ');
          const actTitle = actNice.charAt(0).toUpperCase() + actNice.slice(1);
          window.DS.showDetailsModal({
            title: `Audit log · ${actTitle}`,
            subtitle: `Recorded on ${fmtDT(a.created_at)}`,
            iconHtml: IC.shield,
            badgeHtml: `<span class="tag muted-tag">${esc(a.action)}</span>`,
            rows: [
              { label: 'Action performed', value: a.action },
              { label: 'Actor name', value: nameOf(a.profiles) },
              { label: 'Actor ID', value: a.actor_id || '—' },
              { label: 'Date & time', value: fmtDT(a.created_at) },
              { label: 'Target entity', value: a.target || 'None specified' },
              { label: 'Previous value', value: a.old_value || 'None' },
              { label: 'New value', value: a.new_value || 'None' },
              { label: 'Audit record ID', value: String(a.id) },
            ],
          });
        }));
        window.DS.bindPagination(body, (p) => { auPage = p; renderAuditBody(); });
      };
      $('#adm-au-q', v)?.addEventListener('input', (e) => { auQ = e.target.value.toLowerCase().trim(); auPage = 1; renderAuditBody(); });
      $('#adm-au-actor', v)?.addEventListener('change', (e) => { auActor = e.target.value; auPage = 1; renderAuditBody(); });
      $('#adm-au-sort', v)?.addEventListener('change', (e) => { auSort = e.target.value; auPage = 1; renderAuditBody(); });
      $('#adm-au-reset', v)?.addEventListener('click', () => {
        auQ = ''; auActor = ''; auSort = 'newest'; auPage = 1;
        if ($('#adm-au-q', v)) $('#adm-au-q', v).value = '';
        if ($('#adm-au-actor', v)) $('#adm-au-actor', v).value = '';
        if ($('#adm-au-sort', v)) $('#adm-au-sort', v).value = 'newest';
        renderAuditBody();
      });
      renderAuditBody();
    }
  };

  /* ============================================================
     CALENDAR & LEAVE (admin)
     ============================================================ */
  window.renderLeaveAdmin = async function (v) {
    const people = await loadPeople();
    const pmap = Object.fromEntries(people.map(p => [p.id, p]));
    const [{ data: leaves }, { data: events }, { data: settings }] = await Promise.all([
      sb.from('leave_requests').select('*').order('created_at', { ascending: false }),
      sb.from('calendar_events').select('*').order('start_at', { ascending: false }).limit(200),
      sb.from('org_settings').select('*').limit(1).maybeSingle(),
    ]);
    const leaveList = leaves || [];
    const eventList = events || [];

    v.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Leave requests</h3>
            <p class="small muted" style="margin-top:2px">Time-off requests from team members</p>
          </div>
          <span class="tag muted-tag" id="adm-lv-pg">${leaveList.length} total</span>
        </div>
        ${leaveList.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-lv-q" type="search" placeholder="Search member, reason, or dates…" aria-label="Search leave requests">
            <select class="input rf-select" id="adm-lv-status" aria-label="Filter by status">
              <option value="">All statuses</option>
              <option value="Pending">Pending</option>
              <option value="Approved">Approved</option>
              <option value="Declined">Declined</option>
            </select>
            <select class="input rf-select" id="adm-lv-who" aria-label="Filter by member">
              <option value="">All members</option>
              ${people.map(p => `<option value="${p.id}">${esc(nameOf(p))}</option>`).join('')}
            </select>
            <select class="input rf-select" id="adm-lv-sort" aria-label="Sort leave requests">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="adm-lv-reset">Reset</button>
          </div>
          <div id="adm-leaves-body"></div>
        ` : emptyState('No leave requests', 'Requests from members appear here for approval.')}
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Calendar</h3>
            <p class="small muted" style="margin-top:2px">Holidays, days off, and organization milestones</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="tag muted-tag" id="adm-ev-pg">${eventList.length} events</span>
            <button class="btn sm primary" id="add-event">+ Add holiday or day off</button>
          </div>
        </div>
        <form id="ev-form" novalidate style="margin-bottom:18px;display:none">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="ev-title">Title</label><input class="input" id="ev-title" required placeholder="Public holiday"></div>
            <div class="field"><label class="label" for="ev-type">Type</label><select class="input" id="ev-type"><option value="holiday">Holiday</option><option value="custom">Day off</option><option value="meeting">Meeting</option><option value="task_deadline">Task deadline</option></select></div>
            <div class="field"><label class="label" for="ev-start">Starts</label><input class="input" id="ev-start" type="date" required></div>
            <div class="field"><label class="label" for="ev-end">Ends</label><input class="input" id="ev-end" type="date" required></div>
          </div>
          <div class="field"><label class="label" for="ev-desc">Description (optional)</label><textarea class="input" id="ev-desc" style="min-height:74px" placeholder="Details, schedule notes, or instructions for the team…"></textarea></div>
          <div style="display:flex;gap:10px"><button class="btn primary" type="submit">Add to calendar</button><button class="btn" type="button" id="ev-cancel">Cancel</button></div>
        </form>
        ${eventList.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="adm-ev-q" type="search" placeholder="Search event title or description…" aria-label="Search calendar events">
            <select class="input rf-select" id="adm-ev-type" aria-label="Filter by event type">
              <option value="">All event types</option>
              <option value="holiday">Holiday</option>
              <option value="custom">Day off</option>
              <option value="meeting">Meeting</option>
              <option value="task_deadline">Task deadline</option>
            </select>
            <select class="input rf-select" id="adm-ev-sort" aria-label="Sort calendar events">
              <option value="newest">Sort: Latest date first</option>
              <option value="oldest">Sort: Earliest date first</option>
            </select>
          </div>
          <div id="adm-events-body"></div>
        ` : emptyState('No calendar events', 'Add holidays and days off so the team knows when reports are not expected.')}
      </div>

      <div class="card">
        <div class="card-head"><h3>Daily report deadline</h3></div>
        <form id="dl-form" novalidate>
          <div class="field" style="max-width:260px"><label class="label" for="dl-time">Deadline (WAT)</label>
            <input class="input" id="dl-time" type="time" value="${esc((settings?.daily_report_deadline || '18:00:00').slice(0, 5))}"></div>
          <button class="btn primary" type="submit">Save deadline</button>
          <p class="tiny muted" style="margin-top:10px">Submissions after this time are flagged Late for the admin to judge — never penalised automatically.</p>
        </form>
      </div>`;

    const decideLeave = async (leaveId, userId, ok) => {
      const { error } = await sb.from('leave_requests').update({
        status: ok ? 'Approved' : 'Declined', reviewed_by: S.user.id,
      }).eq('id', leaveId);
      if (error) return toast(error.message, true);
      await audit('leave_' + (ok ? 'approved' : 'declined'), 'leave_requests:' + leaveId);
      await notifyUser(userId, 'leave', `Leave ${ok ? 'approved' : 'declined'}`, null, 'leave');
      toast(ok ? 'Leave approved.' : 'Leave declined.', !ok);
      window.DS.navigate('calendar');
    };

    if (leaveList.length) {
      let lvPage = 1, lvQ = '', lvStatus = '', lvWho = '', lvSort = 'newest';
      const renderLeavesBody = () => {
        const body = $('#adm-leaves-body', v);
        if (!body) return;
        const hasF = Boolean(lvQ || lvStatus || lvWho || lvSort !== 'newest');
        $('#adm-lv-reset', v)?.classList.toggle('hidden', !hasF);
        const filtered = leaveList.filter(l => {
          if (lvStatus && l.status !== lvStatus) return false;
          if (lvWho && l.user_id !== lvWho) return false;
          if (lvQ) {
            const hay = `${nameOf(pmap[l.user_id])} ${pmap[l.user_id]?.email || ''} ${l.reason || ''} ${l.start_date || ''} ${l.end_date || ''}`.toLowerCase();
            if (!hay.includes(lvQ)) return false;
          }
          return true;
        }).sort((a, b) => lvSort === 'oldest'
          ? String(a.created_at || '').localeCompare(String(b.created_at || ''))
          : String(b.created_at || '').localeCompare(String(a.created_at || ''))
        );
        const pg = window.DS.paginate(filtered, lvPage, 10, 'adm-leaves');
        const pgEl = $('#adm-lv-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds ds-wide">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Date Range</th>
                    <th>Reason</th>
                    <th>Status</th>
                    <th>Submitted</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(l => {
                    const person = pmap[l.user_id];
                    const initials = window.DS.getInitials(nameOf(person));
                    return `
                      <tr>
                        <td>
                          <div class="cell-user">
                            <div class="cell-avatar">${esc(initials)}</div>
                            <div class="cell-stack">
                              <span class="cell-primary">${esc(nameOf(person))}</span>
                              <span class="cell-secondary">${esc(person?.email || '—')}</span>
                            </div>
                          </div>
                        </td>
                        <td class="col-nowrap"><b>${fmtD(l.start_date)} → ${fmtD(l.end_date)}</b></td>
                        <td><div class="cell-snippet" title="${esc(window.DS.plainText(l.reason || ''))}">${esc(window.DS.plainText(l.reason) || '—')}</div></td>
                        <td class="col-nowrap">${statusTag(l.status)}</td>
                        <td class="col-nowrap"><span class="cell-secondary">${fmtDT(l.created_at)}</span></td>
                        <td class="col-actions">
                          <div class="cell-actions">
                            <button type="button" class="btn sm ghost" data-view-leave="${l.id}">View</button>
                            ${l.status === 'Pending' ? `
                              <button class="btn sm primary" data-lv="1" data-id="${l.id}" data-who="${l.user_id}">Approve</button>
                              <button class="btn sm alert" data-lv="0" data-id="${l.id}" data-who="${l.user_id}">Decline</button>
                            ` : ''}
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-leaves')}
          </div>
        ` : `<div class="empty"><div class="hint">No leave requests match your filter.</div></div>`;
        $$('[data-view-leave]', body).forEach(b => b.addEventListener('click', () => {
          const l = leaveList.find(x => x.id === b.dataset.viewLeave);
          if (!l) return;
          const person = pmap[l.user_id];
          window.DS.showDetailsModal({
            title: `Leave request · ${nameOf(person)}`,
            subtitle: `${fmtD(l.start_date)} → ${fmtD(l.end_date)}`,
            avatarInitials: window.DS.getInitials(nameOf(person)),
            badgeHtml: statusTag(l.status),
            rows: [
              { label: 'Member name', value: nameOf(person) },
              { label: 'Member email', value: person?.email || '—' },
              { label: 'Start date', value: fmtD(l.start_date) },
              { label: 'End date', value: fmtD(l.end_date) },
              { label: 'Reason / note', value: l.reason || 'No reason provided' },
              { label: 'Status', isHtml: true, value: statusTag(l.status) },
              { label: 'Submitted on', value: fmtDT(l.created_at) },
            ],
            actions: l.status === 'Pending' ? [
              { label: 'Approve', className: 'primary', onClick: () => decideLeave(l.id, l.user_id, true) },
              { label: 'Decline', className: 'alert', onClick: () => decideLeave(l.id, l.user_id, false) },
            ] : [],
          });
        }));
        $$('[data-lv]', body).forEach(b => b.addEventListener('click', () => decideLeave(b.dataset.id, b.dataset.who, b.dataset.lv === '1')));
        window.DS.bindPagination(body, (p) => { lvPage = p; renderLeavesBody(); });
      };
      $('#adm-lv-q', v)?.addEventListener('input', (e) => { lvQ = e.target.value.toLowerCase().trim(); lvPage = 1; renderLeavesBody(); });
      $('#adm-lv-status', v)?.addEventListener('change', (e) => { lvStatus = e.target.value; lvPage = 1; renderLeavesBody(); });
      $('#adm-lv-who', v)?.addEventListener('change', (e) => { lvWho = e.target.value; lvPage = 1; renderLeavesBody(); });
      $('#adm-lv-sort', v)?.addEventListener('change', (e) => { lvSort = e.target.value; lvPage = 1; renderLeavesBody(); });
      $('#adm-lv-reset', v)?.addEventListener('click', () => {
        lvQ = ''; lvStatus = ''; lvWho = ''; lvSort = 'newest'; lvPage = 1;
        ['#adm-lv-q', '#adm-lv-status', '#adm-lv-who'].forEach(sel => { if ($(sel, v)) $(sel, v).value = ''; });
        if ($('#adm-lv-sort', v)) $('#adm-lv-sort', v).value = 'newest';
        renderLeavesBody();
      });
      renderLeavesBody();
    }

    if (eventList.length) {
      let evPage = 1, evQ = '', evType = '', evSort = 'newest';
      const renderEventsBody = () => {
        const body = $('#adm-events-body', v);
        if (!body) return;
        const filtered = eventList.filter(e => {
          if (evType && e.event_type !== evType) return false;
          if (evQ) {
            const hay = `${e.title || ''} ${e.description || ''} ${e.event_type || ''}`.toLowerCase();
            if (!hay.includes(evQ)) return false;
          }
          return true;
        }).sort((a, b) => evSort === 'oldest'
          ? String(a.start_at || '').localeCompare(String(b.start_at || ''))
          : String(b.start_at || '').localeCompare(String(a.start_at || ''))
        );
        const pg = window.DS.paginate(filtered, evPage, 10, 'adm-events');
        const pgEl = $('#adm-ev-pg', v);
        if (pgEl) pgEl.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
        body.innerHTML = pg.items.length ? `
          <div class="table-shell">
            <div class="table-wrap">
              <table class="ds">
                <thead>
                  <tr>
                    <th>Event Title</th>
                    <th>Type</th>
                    <th>Date Range</th>
                    <th>Description</th>
                    <th class="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${pg.items.map(e => `
                    <tr>
                      <td class="col-nowrap"><span class="cell-primary">${esc(e.title)}</span></td>
                      <td class="col-nowrap"><span class="tag muted-tag">${esc(e.event_type)}</span></td>
                      <td class="col-nowrap">${fmtD(e.start_at.slice(0, 10))} → ${fmtD(e.end_at.slice(0, 10))}</td>
                      <td><div class="cell-snippet">${esc(window.DS.plainText(e.description) || '—')}</div></td>
                      <td class="col-actions"><button type="button" class="btn sm ghost" data-view-event="${e.id}">View</button></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
            ${pg.renderBar('adm-events')}
          </div>
        ` : `<div class="empty"><div class="hint">No calendar events match your filter.</div></div>`;
        $$('[data-view-event]', body).forEach(b => b.addEventListener('click', () => {
          const e = eventList.find(x => x.id === b.dataset.viewEvent);
          if (!e) return;
          window.DS.showDetailsModal({
            title: e.title,
            subtitle: `${fmtD(e.start_at.slice(0, 10))} → ${fmtD(e.end_at.slice(0, 10))}`,
            iconHtml: IC.calendar,
            badgeHtml: `<span class="tag muted-tag">${esc(e.event_type || 'Event')}</span>`,
            rows: [
              { label: 'Event title', value: e.title },
              { label: 'Event type', value: e.event_type || 'Holiday' },
              { label: 'Starts', value: fmtD(e.start_at.slice(0, 10)) },
              { label: 'Ends', value: fmtD(e.end_at.slice(0, 10)) },
              { label: 'Description', value: e.description || 'No additional description' },
            ],
          });
        }));
        window.DS.bindPagination(body, (p) => { evPage = p; renderEventsBody(); });
      };
      $('#adm-ev-q', v)?.addEventListener('input', (e) => { evQ = e.target.value.toLowerCase().trim(); evPage = 1; renderEventsBody(); });
      $('#adm-ev-type', v)?.addEventListener('change', (e) => { evType = e.target.value; evPage = 1; renderEventsBody(); });
      $('#adm-ev-sort', v)?.addEventListener('change', (e) => { evSort = e.target.value; evPage = 1; renderEventsBody(); });
      renderEventsBody();
    }

    $('#add-event').addEventListener('click', () => { $('#ev-form').style.display = 'block'; $('#ev-title').focus(); });
    $('#ev-cancel').addEventListener('click', () => { $('#ev-form').style.display = 'none'; });
    $('#ev-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const { error } = await sb.from('calendar_events').insert({
        title: $('#ev-title').value.trim(),
        description: $('#ev-desc')?.value.trim() || null,
        event_type: $('#ev-type').value,
        start_at: new Date($('#ev-start').value + 'T00:00:00').toISOString(),
        end_at: new Date($('#ev-end').value + 'T23:59:00').toISOString(),
        created_by: S.user.id,
      });
      if (error) return toast(error.message, true);
      await audit('calendar_event_created', 'calendar_events:' + $('#ev-title').value);
      toast('Added to the calendar.');
      window.DS.navigate('calendar');
    });

    $('#dl-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = $('#dl-time').value;
      if (settings?.id) await sb.from('org_settings').update({ daily_report_deadline: t }).eq('id', settings.id);
      else await sb.from('org_settings').insert({ daily_report_deadline: t });
      await audit('deadline_changed', 'org_settings', settings?.daily_report_deadline || null, t);
      toast('Deadline saved.');
      window.DS.navigate('calendar');
    });
  };

  /* ============================================================
     LIBRARY (admin)
     ============================================================ */
  window.renderLibraryAdmin = async function (v) {
    const [people, units] = await Promise.all([loadPeople(), loadUnits()]);
    const { data: items } = await sb.from('library_items').select('*, profiles:added_by(full_name)').order('created_at', { ascending: false });
    const { data: grants } = await sb.from('library_grants').select('*');
    const { data: broken } = await sb.from('notifications').select('*').eq('type', 'broken_link').order('created_at', { ascending: false });
    const itemList = items || [];
    const brokenList = broken || [];
    let libPage = 1;
    let libQuery = '';
    let libCat = '';
    let libStatus = '';
    let libSort = 'newest';
    let brokenPage = 1;

    const grantText = (id) => {
      const g = (grants || []).filter(x => x.item_id === id);
      if (!g.length) return '<span class="muted small">No access granted</span>';
      return g.map(x => {
        if (x.scope === 'everyone') return '<span class="tag ok">Everyone</span>';
        if (x.scope.startsWith('member:')) {
          const p = people.find(pp => pp.id === x.scope.slice(7));
          return `<span class="tag">${esc(nameOf(p))}</span>`;
        }
        if (x.scope.startsWith('unit:')) {
          const u = units.find(uu => uu.id === x.scope.slice(5));
          return `<span class="tag">${esc(u?.name || 'Unit')}</span>`;
        }
        return `<span class="tag">${esc(x.scope)}</span>`;
      }).join(' ');
    };

    v.innerHTML = `
      <div class="card">
        <div class="card-head"><h3>Add a library entry</h3></div>
        <form id="li-form" novalidate>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 16px">
            <div class="field"><label class="label" for="li-name">Name</label><input class="input" id="li-name" required placeholder="Pricing playbook 2026"></div>
            <div class="field"><label class="label" for="li-url">URL</label><input class="input" id="li-url" type="url" required placeholder="https://docs.google.com/…"></div>
            <div class="field"><label class="label" for="li-cat">Category</label>
              <select class="input" id="li-cat"><option value="">No category</option>${SECTIONS.map(s => `<option>${esc(s)}</option>`).join('')}<option>Playbook</option><option>Template</option></select></div>
            <div class="field"><label class="label" for="li-scope">Grant access to</label>
              <select class="input" id="li-scope">
                <option value="everyone">Everyone</option>
                <optgroup label="Units">${units.map(u => `<option value="unit:${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}</optgroup>
                <optgroup label="Members">${people.map(p => `<option value="member:${p.id}">${esc(nameOf(p))}</option>`).join('')}</optgroup>
              </select></div>
          </div>
          <div class="field"><label class="label" for="li-desc">Description</label><textarea class="input" id="li-desc" style="min-height:76px" placeholder="Explain what this resource covers and how to use it…"></textarea></div>
          <div class="error-box hidden" id="li-error" style="margin-bottom:14px"></div>
          <button class="btn primary" type="submit">Add entry</button>
          <p class="tiny muted" style="margin-top:10px">Documents are shared as links only — there is no file upload anywhere in the platform.</p>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Library entries</h3>
            <p class="small muted" id="li-count-sub" style="margin-top:2px">${itemList.length} shared document${itemList.length === 1 ? '' : 's'}</p>
          </div>
          <span class="tag muted-tag" id="li-pg-tag">Page 1 of 1</span>
        </div>
        ${itemList.length ? `
          <div class="record-filters">
            <input class="input rf-search" id="li-q" type="search" placeholder="Search document title or description…" aria-label="Search library entries">
            <select class="input rf-select" id="li-cat-filter" aria-label="Filter by category">
              <option value="">All categories</option>${[...new Set(itemList.map(i => i.category).filter(Boolean))].map(c => `<option>${esc(c)}</option>`).join('')}
            </select>
            <select class="input rf-select" id="li-status-filter" aria-label="Filter by status">
              <option value="">All statuses</option>
              <option value="ok">Active</option>
              <option value="broken">Broken link</option>
            </select>
            <select class="input rf-select" id="li-sort" aria-label="Sort library entries">
              <option value="newest">Sort: Newest first</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="opens_desc">Sort: Most opened</option>
              <option value="title">Sort: Title A–Z</option>
            </select>
            <button type="button" class="btn sm ghost rf-reset hidden" id="li-reset">Reset</button>
          </div>
        ` : ''}
        <div id="li-body"></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>Broken link reports</h3><span class="tag ${brokenList.length ? 'alert' : 'muted-tag'}">${brokenList.length} open</span></div>
        <div id="li-broken-body"></div>
      </div>
    `;

    function renderBrokenBody() {
      const bBody = $('#li-broken-body', v);
      if (!bBody) return;
      if (!brokenList.length) {
        bBody.innerHTML = emptyState('No broken links reported', 'Members can report a dead link from their library view.');
        return;
      }
      const bpg = window.DS.paginate(brokenList, brokenPage, 10, 'adm-broken-links');
      bBody.innerHTML = `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-compact">
              <thead>
                <tr>
                  <th>Report</th>
                  <th>Target</th>
                  <th>Reported At</th>
                </tr>
              </thead>
              <tbody>
                ${bpg.items.map(b => `
                  <tr>
                    <td><span class="cell-primary">${esc(b.title)}</span></td>
                    <td><code class="mono-id">${esc(b.body || '—')}</code></td>
                    <td class="col-nowrap">${fmtDT(b.created_at)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          ${bpg.renderBar('adm-broken-links')}
        </div>
      `;
      window.DS.bindPagination(bBody, (p) => { brokenPage = p; renderBrokenBody(); });
    }

    function renderLibBody() {
      const hasLF = Boolean(libQuery || libCat || libStatus || libSort !== 'newest');
      $('#li-reset', v)?.classList.toggle('hidden', !hasLF);
      const filtered = itemList.filter(i => {
        const hay = ((i.title || '') + ' ' + (i.description || '')).toLowerCase();
        if (libQuery && !hay.includes(libQuery)) return false;
        if (libCat && (i.category || '') !== libCat) return false;
        if (libStatus === 'broken' && !i.broken_link) return false;
        if (libStatus === 'ok' && i.broken_link) return false;
        return true;
      }).sort((a, b) => {
        if (libSort === 'oldest') return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        if (libSort === 'opens_desc') return (b.open_count || 0) - (a.open_count || 0);
        if (libSort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
      });
      const pg = window.DS.paginate(filtered, libPage, 10, 'adm-lib');
      const pgTag = $('#li-pg-tag', v);
      if (pgTag) pgTag.textContent = `Page ${pg.curPage} of ${pg.totalPages}`;
      const sub = $('#li-count-sub', v);
      if (sub) sub.textContent = (libQuery || libCat || libStatus)
        ? `${filtered.length} matching document${filtered.length === 1 ? '' : 's'} of ${itemList.length}`
        : `${itemList.length} shared document${itemList.length === 1 ? '' : 's'}`;

      const body = $('#li-body', v);
      if (!body) return;
      body.innerHTML = pg.items.length ? `
        <div class="table-shell">
          <div class="table-wrap">
            <table class="ds ds-wide">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Category</th>
                  <th>Access Scope</th>
                  <th>Added By</th>
                  <th class="col-num">Opens</th>
                  <th>Status</th>
                  <th class="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${pg.items.map(i => {
                  const actions = [
                    { label: 'View details', icon: IC.eye, attrs: `data-view-lib="${i.id}"` },
                    { label: 'Access permissions', icon: IC.users, attrs: `data-grant="${i.id}"` },
                    { label: 'Open link ↗', icon: IC.external, attrs: `onclick="window.open('${esc(i.url)}', '_blank')"` },
                    { divider: true },
                    { label: 'Delete entry', icon: IC.trash, isAlert: true, attrs: `data-delitem="${i.id}"` },
                  ];
                  return `
                    <tr>
                      <td>
                        <div class="cell-stack">
                          <span class="cell-primary-wrap">${esc(i.title)}</span>
                          ${i.description ? `<span class="cell-snippet" title="${esc(window.DS.plainText(i.description))}">${esc(window.DS.plainText(i.description))}</span>` : ''}
                        </div>
                      </td>
                      <td class="col-nowrap">${i.category ? `<span class="tag muted-tag">${esc(i.category)}</span>` : '<span class="muted">—</span>'}</td>
                      <td class="col-nowrap"><div class="cell-tags">${grantText(i.id)}</div></td>
                      <td class="col-nowrap">${esc(nameOf(i.profiles))}</td>
                      <td class="col-num"><b>${i.open_count || 0}</b></td>
                      <td class="col-nowrap">${i.broken_link ? '<span class="tag alert">Broken link</span>' : '<span class="tag ok">Active</span>'}</td>
                      <td class="col-actions">
                        <div class="cell-actions">
                          <button type="button" class="btn sm ghost" data-view-lib="${i.id}">View</button>
                          <a class="btn sm" href="${esc(i.url)}" target="_blank" rel="noopener">Open ↗</a>
                          ${window.DS.renderActionMenu(actions)}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${pg.renderBar('adm-lib')}
        </div>
      ` : emptyState((libQuery || libCat || libStatus) ? 'No matching documents' : 'The library is empty', (libQuery || libCat || libStatus) ? 'Try clearing the search or category filter.' : 'Add a link above and grant access to the people who need it.');

      $$('[data-view-lib]', body).forEach(b => b.addEventListener('click', () => {
        const item = itemList.find(x => x.id === b.dataset.viewLib);
        if (!item) return;
        window.DS.showDetailsModal({
          title: item.title,
          subtitle: `Library document · ${item.category || 'General'}`,
          iconHtml: IC.library,
          badgeHtml: item.broken_link ? '<span class="tag alert">Broken link</span>' : '<span class="tag ok">Active</span>',
          wide: true,
          rows: [
            { label: 'Document title', value: item.title },
            { label: 'Category', value: item.category || 'None' },
            { label: 'Description', value: item.description || 'No description provided' },
            { label: 'Link URL', isHtml: true, value: `<a href="${esc(item.url)}" target="_blank" rel="noopener" style="word-break:break-all">${esc(item.url)} ↗</a>` },
            { label: 'Access scope', isHtml: true, value: grantText(item.id) },
            { label: 'Added by', value: nameOf(item.profiles) },
            { label: 'Total opens', value: String(item.open_count || 0) },
            { label: 'Broken link reported', value: item.last_broken_report_at ? fmtDT(item.last_broken_report_at) : 'No broken reports' },
          ],
          actions: [
            { label: 'Access permissions', onClick: () => grantModal(item.id, people, units, grants) },
            { label: 'Open document ↗', className: 'primary', href: item.url },
          ],
        });
      }));
      $$('[data-grant]', body).forEach(b => b.addEventListener('click', () => grantModal(b.dataset.grant, people, units, grants)));
      $$('[data-delitem]', body).forEach(b => b.addEventListener('click', async () => {
        const ok = await window.DS.confirmModal({
          title: 'Delete library entry',
          message: 'Delete this library entry and revoke all access grants for it?',
          confirmLabel: 'Delete entry',
          isAlert: true,
        });
        if (!ok) return;
        await sb.from('library_grants').delete().eq('item_id', b.dataset.delitem);
        await sb.from('library_items').delete().eq('id', b.dataset.delitem);
        await audit('library_item_deleted', 'library_items:' + b.dataset.delitem);
        toast('✓ Entry deleted.', true);
        window.DS.navigate('library');
      }));
      window.DS.initActionMenus(body);
      window.DS.bindPagination(body, (p) => { libPage = p; renderLibBody(); });
    }

    function bindLib() {
      $('#li-q')?.addEventListener('input', (e) => { libQuery = e.target.value.toLowerCase().trim(); libPage = 1; renderLibBody(); });
      $('#li-cat-filter')?.addEventListener('change', (e) => { libCat = e.target.value; libPage = 1; renderLibBody(); });
      $('#li-status-filter')?.addEventListener('change', (e) => { libStatus = e.target.value; libPage = 1; renderLibBody(); });
      $('#li-sort')?.addEventListener('change', (e) => { libSort = e.target.value; libPage = 1; renderLibBody(); });
      $('#li-reset')?.addEventListener('click', () => {
        libQuery = ''; libCat = ''; libStatus = ''; libSort = 'newest'; libPage = 1;
        ['#li-q', '#li-cat-filter', '#li-status-filter'].forEach(sel => { if ($(sel)) $(sel).value = ''; });
        if ($('#li-sort')) $('#li-sort').value = 'newest';
        renderLibBody();
      });

      $('#li-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const err = $('#li-error');
        err.classList.remove('show');
        const title = $('#li-name').value.trim();
        const url = $('#li-url').value.trim();
        if (!title || !url) { err.textContent = 'Name and URL are required.'; err.classList.add('show'); return; }
        const { data: created, error } = await sb.from('library_items').insert({
          title, url, description: $('#li-desc').value.trim() || null,
          category: $('#li-cat').value || null, added_by: S.user.id,
        }).select().single();
        if (error) { err.textContent = error.message; err.classList.add('show'); return; }
        await sb.from('library_grants').insert({ item_id: created.id, scope: $('#li-scope').value });
        await audit('library_item_created', 'library_items:' + created.id, null, title);
        toast('✓ Library entry added.');
        window.DS.navigate('library');
      });
    }

    renderLibBody();
    renderBrokenBody();
    bindLib();
  };

  function grantModal(itemId, people, units, grants) {
    const mine = (grants || []).filter(g => g.item_id === itemId);
    const scopeLabel = (scope) => {
      if (scope === 'everyone') return 'Everyone';
      if (scope.startsWith('unit:')) {
        const u = units.find(uu => uu.id === scope.slice(5));
        return `Unit: ${u ? unitOptionLabel(u) : scope.slice(5)}`;
      }
      if (scope.startsWith('member:')) {
        const p = people.find(pp => pp.id === scope.slice(7));
        return `Member: ${nameOf(p)}`;
      }
      return scope;
    };
    window.DS.modal.open(`
      <div class="modal-head">
        <div>
          <h2 style="margin:0 0 4px">Access permissions</h2>
          <p class="muted small" style="margin:0">Grant access to everyone, a unit, or individual members.</p>
        </div>
        <button type="button" class="btn sm ghost" id="gr-close-x" aria-label="Close" style="padding:4px 8px">✕</button>
      </div>
      <form id="gr-form" novalidate>
        <div class="field"><label class="label" for="gr-scope">Add access</label>
          <select class="input" id="gr-scope">
            <option value="everyone">Everyone</option>
            <optgroup label="Units">${units.map(u => `<option value="unit:${u.id}">${esc(unitOptionLabel(u))}</option>`).join('')}</optgroup>
            <optgroup label="Members">${people.map(p => `<option value="member:${p.id}">${esc(nameOf(p))}</option>`).join('')}</optgroup>
          </select></div>
        <button class="btn primary" type="submit" style="width:100%;margin-bottom:18px">Grant access</button>
        <span class="label">Current access</span>
        ${mine.length ? `<div class="row-list">${mine.map(g => `<div class="row" style="padding:10px 14px"><div class="row-main"><div class="t" style="font-size:13px">${esc(scopeLabel(g.scope))}</div></div>
          <button class="btn sm ghost alert" type="button" data-rmgrant="${g.id}" aria-label="Remove access">Remove</button></div>`).join('')}</div>`
        : '<div class="small muted">No access granted yet.</div>'}
        <div class="modal-actions" style="margin-top:16px"><button class="btn" type="button" id="gr-done">Done</button></div>
      </form>`);
    $('#gr-close-x')?.addEventListener('click', window.DS.modal.close);
    $('#gr-done').addEventListener('click', window.DS.modal.close);
    $('#gr-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const { error } = await sb.from('library_grants').insert({ item_id: itemId, scope: $('#gr-scope').value });
      if (error) return toast(error.message, true);
      await audit('library_grant_added', 'library_items:' + itemId, null, $('#gr-scope').value);
      window.DS.modal.close();
      toast('Access granted.');
      window.DS.navigate('library');
    });
    $$('[data-rmgrant]').forEach(b => b.addEventListener('click', async () => {
      await sb.from('library_grants').delete().eq('id', b.dataset.rmgrant);
      window.DS.modal.close();
      toast('Access removed.');
      window.DS.navigate('library');
    }));
  }

  /* ============================================================
     CHANNELS (admin)
     ============================================================ */
  window.renderChannelsAdmin = async function (v) {
    if (window.DS && window.DS.renderChannelsWorkspace) {
      await window.DS.renderChannelsWorkspace(v, { isAdmin: true });
    }
  };

  /* ============================================================
     ADMIN-ONLY ROUTES
     ============================================================ */
  window.DS.registerRoute('calendar', {
    title: 'Calendar & leave', sub: 'Months, weeks, holidays, days off, leave approvals',
    render: async (v) => { await window.renderLeaveAdmin(v); },
  });
})();
