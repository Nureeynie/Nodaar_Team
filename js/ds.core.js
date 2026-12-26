/* Nodaar DS — core: client, auth, router, shared UI helpers */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  const SUPABASE_URL = (typeof window !== 'undefined' && (window.__ENV?.VITE_SUPABASE_URL || window.CONFIG?.SUPABASE_URL))
    || (typeof localStorage !== 'undefined' && localStorage.getItem('VITE_SUPABASE_URL'))
    || 'https://xzrczuoxlujzmztkupbz.supabase.co';
  const SUPABASE_ANON_KEY = (typeof window !== 'undefined' && (window.__ENV?.VITE_SUPABASE_ANON_KEY || window.CONFIG?.SUPABASE_ANON_KEY))
    || (typeof localStorage !== 'undefined' && localStorage.getItem('VITE_SUPABASE_ANON_KEY'))
    || 'sb_publishable_rmA0mlX3rpylvgJ47uBktA_yv2085CN';

  function createSb() {
    if (typeof window !== 'undefined' && window.supabase && window.supabase.createClient) {
      return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    }
    return null;
  }
  let rawSb = createSb();
  const sb = new Proxy({}, {
    get(_t, prop) {
      if (!rawSb) rawSb = createSb();
      if (!rawSb) throw new Error('Supabase client not initialized yet');
      const val = rawSb[prop];
      return typeof val === 'function' ? val.bind(rawSb) : val;
    }
  });

  const S = {
    get sb() { if (!rawSb) rawSb = createSb(); return rawSb || sb; },
    user: null, profile: null, role: 'Member',
    route: 'dashboard', loading: false,
  };
  window.DS = { $, $$, esc, S, get sb() { return S.sb; } };

  const todayLagos = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
  const fmtDT = (iso) => iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const fmtD = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString([], { dateStyle: 'medium' }) : '—';
  window.DS.fmt = { todayLagos, fmtDT, fmtD };

  const isAdminProfile = () => S.profile?.access_level === 'Admin';
  const isAdmin = () => S.role === 'Admin' && isAdminProfile();
  window.DS.auth = {
    isAdmin,
    isAdminProfile,
    get signOut() { return signOut; },
    get executeSignIn() { return executeSignIn; },
    get boot() { return boot; }
  };
  window.DS.signOut = (...args) => signOut(...args);

  // meetings table carries both a legacy shape (meeting_date + time columns)
  // and a PRD shape (starts_at / ends_at). This normalises to one object and
  // computes deterministic start/end timestamps & live/ended lifecycle phase.
  function normaliseMeeting(m) {
    if (!m) return null;
    const startsAt = m.starts_at || (m.meeting_date && m.start_time ? `${m.meeting_date}T${String(m.start_time).slice(0, 5)}` : (m.meeting_date ? `${m.meeting_date}T09:00` : null));
    let endsAt = m.ends_at || (m.meeting_date && m.end_time ? `${m.meeting_date}T${String(m.end_time).slice(0, 5)}` : null);
    if (!endsAt && startsAt) {
      const sDate = new Date(startsAt);
      if (!Number.isNaN(sDate.getTime())) {
        endsAt = new Date(sDate.getTime() + 60 * 60 * 1000).toISOString();
      }
    }
    return {
      ...m,
      starts_at: startsAt,
      ends_at: endsAt,
      link: m.location || m.meet_link || null,
      notes_link: m.drive_notes_link || m.minutes || null,
      minutes: m.minutes || m.drive_notes_link || null,
      agenda: m.agenda || m.description || null,
    };
  }
  window.DS.meeting = normaliseMeeting;

  const toHHMM = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  window.DS.nowHHMM = () => toHHMM(new Date().toISOString());

  window.DS.meetingPhase = function (raw) {
    const m = normaliseMeeting(raw);
    if (!m || !m.starts_at) {
      return { phase: 'upcoming', startMs: 0, endMs: 0, schedStartHHMM: '09:00', schedEndHHMM: '10:00' };
    }
    const startMs = new Date(m.starts_at).getTime();
    const rawEndMs = m.ends_at ? new Date(m.ends_at).getTime() : (startMs + 60 * 60 * 1000);
    const endMs = rawEndMs > startMs ? rawEndMs : (startMs + 60 * 60 * 1000);
    const now = Date.now();
    let phase = 'upcoming';
    if (now >= startMs && now <= endMs) phase = 'live';
    else if (now > endMs) phase = 'ended';
    return {
      phase,
      startMs,
      endMs,
      schedStartHHMM: toHHMM(m.starts_at) || '09:00',
      schedEndHHMM: toHHMM(new Date(endMs).toISOString()) || '10:00',
      durationMin: Math.max(15, Math.round((endMs - startMs) / 60000)),
    };
  };

  window.DS.calcClockStats = function (clockIn, clockOut, schedStartHHMM) {
    const parseMin = (hhmm) => {
      const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})/);
      if (!m) return null;
      return Number(m[1]) * 60 + Number(m[2]);
    };
    const inM = parseMin(clockIn);
    const outM = parseMin(clockOut);
    const schedM = parseMin(schedStartHHMM);
    let durationMin = null;
    if (inM != null && outM != null) {
      durationMin = outM >= inM ? (outM - inM) : (outM + 1440 - inM);
    }
    let punctuality = '';
    let isLateEntry = false;
    if (inM != null && schedM != null) {
      const diff = inM - schedM;
      if (diff <= 2) punctuality = diff < -2 ? `Entered ${Math.abs(diff)}m early` : 'On time';
      else { punctuality = `Entered ${diff}m after start`; isLateEntry = true; }
    }
    const durText = durationMin != null
      ? (durationMin >= 60 ? `${Math.floor(durationMin / 60)}h ${durationMin % 60}m` : `${durationMin}m`)
      : '';
    return { durationMin, durText, punctuality, isLateEntry };
  };

  // Serialize & parse post-meeting attendance report (clock_in, clock_out, stayed_till_close, understanding, contribution, feedback)
  window.DS.formatMeetingReportNote = function (d = {}) {
    if (!d.attended) {
      return `[ABSENT]\nReason: ${(d.absence_reason || d.feedback || 'Could not attend').trim()}`;
    }
    const lines = [
      `[ATTENDANCE] In: ${d.clock_in || '—'} | Out: ${d.clock_out || '—'} | Stayed till close: ${d.stayed_till_close === false ? 'No (Left early)' : 'Yes'}`,
      `Understanding: ${(d.understanding || '').trim() || '—'}`,
      `Contribution: ${(d.contribution || '').trim() || '—'}`,
    ];
    if (d.feedback && d.feedback.trim()) {
      lines.push(`Feedback: ${d.feedback.trim()}`);
    }
    return lines.join('\n');
  };

  window.DS.parseMeetingReport = function (row) {
    if (!row) return null;
    const rawNote = String(row.note || row.notes || '').trim();
    const attended = row.attended !== undefined ? Boolean(row.attended) : (row.present !== undefined ? Boolean(row.present) : !rawNote.startsWith('[ABSENT]'));

    let clock_in = row.clock_in || '';
    let clock_out = row.clock_out || '';
    let stayed_till_close = row.stayed_till_close !== undefined && row.stayed_till_close !== null ? Boolean(row.stayed_till_close) : true;
    let understanding = row.understanding || '';
    let contribution = row.contribution || '';
    let feedback = row.feedback || '';
    let absence_reason = row.absence_reason || '';

    if (rawNote) {
      const attMatch = rawNote.match(/\[ATTENDANCE\]\s*In:\s*([^|\n]+)\|\s*Out:\s*([^|\n]+)\|\s*Stayed till close:\s*([^\n]+)/i);
      if (attMatch) {
        if (!clock_in && attMatch[1].trim() !== '—') clock_in = attMatch[1].trim();
        if (!clock_out && attMatch[2].trim() !== '—') clock_out = attMatch[2].trim();
        if (row.stayed_till_close === undefined || row.stayed_till_close === null) {
          stayed_till_close = !/no|early/i.test(attMatch[3]);
        }
      }
      const undMatch = rawNote.match(/Understanding:\s*([\s\S]*?)(?=\nContribution:|\nFeedback:|$)/i);
      if (undMatch && !understanding) understanding = undMatch[1].trim();

      const conMatch = rawNote.match(/Contribution:\s*([\s\S]*?)(?=\nFeedback:|·\s*Feedback:|$)/i);
      if (conMatch && !contribution) contribution = conMatch[1].trim();

      const fbMatch = rawNote.match(/(?:\n|·\s*)Feedback:\s*([\s\S]*?)$/i);
      if (fbMatch && !feedback) feedback = fbMatch[1].trim();

      const absMatch = rawNote.match(/\[ABSENT\]\s*\n?Reason:\s*([\s\S]*?)$/i);
      if (absMatch && !absence_reason) absence_reason = absMatch[1].trim();

      if (!understanding && !contribution && !absence_reason && !attMatch) {
        understanding = rawNote;
      }
    }

    const hasSubmittedReport = Boolean(
      rawNote || understanding || contribution || absence_reason || clock_in || clock_out
    );

    return {
      ...row,
      attended,
      clock_in,
      clock_out,
      stayed_till_close,
      understanding: understanding === '—' ? '' : understanding,
      contribution: contribution === '—' ? '' : contribution,
      feedback: feedback === '—' ? '' : feedback,
      absence_reason,
      hasSubmittedReport,
      rawNote,
    };
  };

  window.DS.saveMeetingAttendanceReport = async function (meetingId, payload) {
    const uid = payload.user_id || S.user?.id;
    const noteText = window.DS.formatMeetingReportNote(payload);
    let savedToAttendance = false;
    let savedToParticipants = false;
    let lastError = null;

    // 1. Try meeting_attendance with full v15 structured columns
    const extRow = {
      meeting_id: meetingId,
      user_id: uid,
      attended: Boolean(payload.attended),
      note: noteText,
      clock_in: payload.clock_in || null,
      clock_out: payload.clock_out || null,
      stayed_till_close: payload.attended ? Boolean(payload.stayed_till_close !== false) : false,
      understanding: payload.understanding || null,
      contribution: payload.contribution || null,
      feedback: payload.feedback || null,
      absence_reason: payload.absence_reason || null,
      submitted_at: new Date().toISOString(),
    };
    const r1 = await sb.from('meeting_attendance').upsert(extRow, { onConflict: 'meeting_id,user_id' }).select('id');
    if (!r1.error && r1.data && r1.data.length) {
      savedToAttendance = true;
    } else {
      // 2. Fallback to base meeting_attendance columns if v15 columns not yet migrated
      const baseRow = {
        meeting_id: meetingId,
        user_id: uid,
        attended: Boolean(payload.attended),
        note: noteText,
      };
      const r2 = await sb.from('meeting_attendance').upsert(baseRow, { onConflict: 'meeting_id,user_id' }).select('id');
      if (!r2.error && r2.data && r2.data.length) {
        savedToAttendance = true;
      } else {
        lastError = r2.error || r1.error;
      }
    }

    // 3. Also sync meeting_participants (has authenticated write RLS on v4+ schemas)
    try {
      const partRow = {
        meeting_id: meetingId,
        user_id: uid,
        present: Boolean(payload.attended),
        present_pct: payload.attended ? 100 : 0,
        stayed_till_close: payload.attended ? Boolean(payload.stayed_till_close !== false) : false,
        stayed_pct: payload.attended ? (payload.stayed_till_close === false ? 60 : 100) : 0,
        notes: noteText,
      };
      const r3 = await sb.from('meeting_participants').upsert(partRow, { onConflict: 'meeting_id,user_id' }).select('id');
      if (!r3.error && r3.data && r3.data.length) {
        savedToParticipants = true;
      }
    } catch {}

    if (!savedToAttendance && !savedToParticipants) {
      throw new Error(lastError?.message || 'Could not save meeting attendance report. Ask an admin to run schema.v15.smooth-team-ops.sql.');
    }
    return { savedToAttendance, savedToParticipants };
  };

  window.DS.loadMergedMeetingReports = async function (meetingIds = null) {
    let q1 = sb.from('meeting_attendance').select('*');
    let q2 = sb.from('meeting_participants').select('*');
    if (Array.isArray(meetingIds) && meetingIds.length) {
      q1 = q1.in('meeting_id', meetingIds);
      q2 = q2.in('meeting_id', meetingIds);
    }
    const [attRes, partRes] = await Promise.all([
      q1,
      q2.then(r => r, () => ({ data: [] })),
    ]);
    const map = new Map();
    for (const p of (partRes.data || [])) {
      const key = `${p.meeting_id}:${p.user_id}`;
      map.set(key, window.DS.parseMeetingReport({
        id: p.id,
        source: 'meeting_participants',
        meeting_id: p.meeting_id,
        user_id: p.user_id,
        attended: p.present,
        stayed_till_close: p.stayed_till_close,
        note: p.notes,
        created_at: p.created_at,
        scored: Boolean(p.scored_by),
        score: p.overall_pct || null,
      }));
    }
    for (const a of (attRes.data || [])) {
      const key = `${a.meeting_id}:${a.user_id}`;
      const prev = map.get(key);
      const parsedA = window.DS.parseMeetingReport({ ...a, source: 'meeting_attendance' });
      if (prev && !parsedA.hasSubmittedReport && prev.hasSubmittedReport) {
        map.set(key, {
          ...prev,
          id: a.id,
          attendance_id: a.id,
          participant_id: prev.id,
          scored: a.scored || prev.scored,
          score: a.score ?? prev.score,
          review_note: a.review_note || null,
        });
      } else {
        map.set(key, {
          ...parsedA,
          attendance_id: a.id,
          participant_id: prev?.id || null,
        });
      }
    }
    return [...map.values()];
  };

  // Automatic ISO week & month period helper + DB provisioner
  window.DS.currentPeriodBounds = function () {
    const todayStr = todayLagos();
    const [Y, M, D] = todayStr.split('-').map(Number);
    const utc = new Date(Date.UTC(Y, M - 1, D));
    const dayNum = (utc.getUTCDay() + 6) % 7; // 0 = Mon .. 6 = Sun
    const mon = new Date(utc);
    mon.setUTCDate(utc.getUTCDate() - dayNum);
    const sun = new Date(mon);
    sun.setUTCDate(mon.getUTCDate() + 6);

    const thu = new Date(mon);
    thu.setUTCDate(mon.getUTCDate() + 3);
    const firstThu = new Date(Date.UTC(thu.getUTCFullYear(), 0, 4));
    const wk = 1 + Math.round(((thu - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
    const weekLabel = `${thu.getUTCFullYear()}-W${String(wk).padStart(2, '0')}`;
    const fmtIsoDate = (dt) => dt.toISOString().slice(0, 10);

    const monthLabel = `${Y}-${String(M).padStart(2, '0')}`;
    const monthStart = `${monthLabel}-01`;
    const lastDay = new Date(Date.UTC(Y, M, 0)).getUTCDate();
    const monthEnd = `${monthLabel}-${String(lastDay).padStart(2, '0')}`;

    return {
      weekLabel,
      weekStart: fmtIsoDate(mon),
      weekEnd: fmtIsoDate(sun),
      monthLabel,
      monthStart,
      monthEnd,
    };
  };

  window.DS.ensureActivePeriods = async function () {
    const b = window.DS.currentPeriodBounds();
    try { await sb.rpc('ensure_current_periods'); } catch {}

    let [{ data: wk }, { data: mo }] = await Promise.all([
      sb.from('periods').select('*').eq('type', 'weekly').eq('label', b.weekLabel).maybeSingle(),
      sb.from('periods').select('*').eq('type', 'monthly').eq('label', b.monthLabel).maybeSingle(),
    ]);

    if (isAdminProfile()) {
      if (!wk) {
        const { data: createdWk } = await sb.from('periods').upsert({
          type: 'weekly', label: b.weekLabel, start_date: b.weekStart, end_date: b.weekEnd, locked: false,
        }, { onConflict: 'type,label' }).select('*').maybeSingle();
        if (createdWk) wk = createdWk;
      }
      if (!mo) {
        const { data: createdMo } = await sb.from('periods').upsert({
          type: 'monthly', label: b.monthLabel, start_date: b.monthStart, end_date: b.monthEnd, locked: false,
        }, { onConflict: 'type,label' }).select('*').maybeSingle();
        if (createdMo) mo = createdMo;
      }
    }

    if (!wk) {
      const { data: latestOpenWk } = await sb.from('periods').select('*').eq('type', 'weekly').eq('locked', false).order('start_date', { ascending: false }).limit(1).maybeSingle();
      wk = latestOpenWk || null;
    }

    return { ...b, weeklyPeriod: wk, monthlyPeriod: mo };
  };

  window.DS.nameOf = (p) => (p && (p.full_name || p.email)) || 'Unknown';
  window.DS.lateBy = function (minutes) {
    if (!minutes || minutes <= 0) return '';
    const h = Math.floor(minutes / 60), m = minutes % 60;
    const parts = [];
    if (h) parts.push(h + 'h');
    if (m || !h) parts.push(m + 'm');
    return parts.join(' ');
  };

  // ── toast ──
  let toastEl;
  function toast(msg, typeOrIsErr) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    const isErr = typeOrIsErr === true || typeOrIsErr === 'error';
    const isSuccess = typeOrIsErr === 'success' || (!isErr && (
      /success|saved|submitted|updated|created|done/i.test(String(msg || ''))
    ));

    let bg = '#07192F';
    let borderLeft = '4px solid #FE8A03';
    let icon = '';
    if (isErr) {
      bg = '#C4321C';
      borderLeft = '4px solid #FCA5A5';
      icon = '✕ ';
    } else if (isSuccess) {
      bg = '#166534';
      borderLeft = '4px solid #86EFAC';
      icon = '✓ ';
    }

    toastEl.style.cssText = `
      position: fixed;
      bottom: 28px;
      left: 50%;
      transform: translateX(-50%);
      background: ${bg};
      color: #FFFFFF;
      padding: 12px 22px;
      border-radius: 12px;
      font-size: 13.5px;
      font-weight: 700;
      z-index: 9999;
      max-width: 90vw;
      box-shadow: 0 14px 34px rgba(7,25,47,0.32);
      display: flex;
      align-items: center;
      gap: 8px;
      transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
      border: 1px solid rgba(255,255,255,0.16);
      border-left: ${borderLeft};
      pointer-events: none;
    `;
    const cleanMsg = String(msg || '');
    toastEl.textContent = cleanMsg.startsWith('✓') || cleanMsg.startsWith('✕') ? cleanMsg : icon + cleanMsg;
    toastEl.style.display = 'flex';
    toastEl.style.opacity = '1';
    toastEl.style.visibility = 'visible';

    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => {
      toastEl.style.opacity = '0';
      toastEl.style.visibility = 'hidden';
      toastEl.style.display = 'none';
    }, 3200);
  }
  toast.success = (m) => toast(m, 'success');
  toast.error = (m) => toast(m, 'error');
  window.DS.toast = toast;

  // ── Rich Text Formatting Helpers & Visual WYSIWYG Editor (Bold, Italic, Underline, Bullets, Numbered) ──
  function formatInlineRichHtml(escapedStr) {
    let s = String(escapedStr || '');
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__(.+?)__/g, '<u>$1</u>');
    s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    return s;
  }

  window.DS.plainText = function (raw) {
    if (raw == null || raw === '') return '';
    return String(raw)
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1$2')
      .replace(/\r?\n+/g, ' · ')
      .trim();
  };

  window.DS.hasRichFormatting = function (raw) {
    if (!raw || typeof raw !== 'string') return false;
    return /\n|\*\*.+?\*\*|__.+?__|^\s*(?:[•●▪▸\-*]|\d+[\.\)])\s+/m.test(raw);
  };

  window.DS.renderRichText = function (raw) {
    if (raw == null || raw === '') return '—';
    const text = String(raw);
    const lines = text.split(/\r?\n/);
    const out = [];
    let listType = null; // 'ul' | 'ol'
    let listItems = [];

    const flushList = () => {
      if (!listType || !listItems.length) return;
      const cls = listType === 'ol' ? 'ds-rich-ol' : 'ds-rich-ul';
      out.push(`<${listType} class="${cls}">${listItems.map(li => `<li>${li}</li>`).join('')}</${listType}>`);
      listType = null;
      listItems = [];
    };

    for (const rawLine of lines) {
      const bulletMatch = rawLine.match(/^\s*(?:[•●▪▸\-*])\s+(.+)$/);
      const numMatch = rawLine.match(/^\s*\d+[\.\)]\s+(.+)$/);
      if (bulletMatch) {
        if (listType !== 'ul') flushList();
        listType = 'ul';
        listItems.push(formatInlineRichHtml(esc(bulletMatch[1])));
      } else if (numMatch) {
        if (listType !== 'ol') flushList();
        listType = 'ol';
        listItems.push(formatInlineRichHtml(esc(numMatch[1])));
      } else {
        flushList();
        if (!rawLine.trim()) {
          out.push('<div class="ds-rich-gap"></div>');
        } else {
          out.push(`<div class="ds-rich-p">${formatInlineRichHtml(esc(rawLine))}</div>`);
        }
      }
    }
    flushList();
    return `<div class="ds-rich-view">${out.join('')}</div>`;
  };

  function formattedTextToEditorHtml(raw) {
    if (!raw || !String(raw).trim()) return '';
    const lines = String(raw).split(/\r?\n/);
    const out = [];
    let listType = null;
    let listItems = [];
    const flush = () => {
      if (!listType || !listItems.length) return;
      out.push(`<${listType}>${listItems.map(li => `<li>${li}</li>`).join('')}</${listType}>`);
      listType = null;
      listItems = [];
    };
    for (const line of lines) {
      const bm = line.match(/^\s*(?:[•●▪▸\-*])\s+(.+)$/);
      const nm = line.match(/^\s*\d+[\.\)]\s+(.+)$/);
      if (bm) {
        if (listType !== 'ul') flush();
        listType = 'ul';
        listItems.push(formatInlineRichHtml(esc(bm[1])));
      } else if (nm) {
        if (listType !== 'ol') flush();
        listType = 'ol';
        listItems.push(formatInlineRichHtml(esc(nm[1])));
      } else {
        flush();
        out.push(line.trim() ? `<div>${formatInlineRichHtml(esc(line))}</div>` : '<div><br></div>');
      }
    }
    flush();
    return out.join('');
  }

  function wrapMarkerSafe(inner, marker) {
    if (!inner) return '';
    return inner.split('\n').map(seg => {
      const m = seg.match(/^(\s*)(.*?)(\s*)$/);
      if (!m || !m[2]) return seg;
      return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
    }).join('\n');
  }

  function serializeEditorNodes(root) {
    const walkInline = (node) => {
      if (node.nodeType === 3) return (node.nodeValue || '').replace(/\u00A0/g, ' ');
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'br') return '\n';
      if (tag === 'ul' || tag === 'ol') return '\n' + walkList(node, tag) + '\n';
      const inner = [...node.childNodes].map(walkInline).join('');
      if (tag === 'b' || tag === 'strong') return wrapMarkerSafe(inner, '**');
      if (tag === 'u') return wrapMarkerSafe(inner, '__');
      if (tag === 'i' || tag === 'em') return wrapMarkerSafe(inner, '*');
      if (tag === 'div' || tag === 'p' || tag === 'blockquote' || tag === 'section') {
        if (node.childNodes.length === 1 && node.firstChild.nodeName === 'BR') return '\n';
        return inner + '\n';
      }
      return inner;
    };

    const walkList = (listEl, listTag) => {
      const items = [];
      let idx = 1;
      for (const child of listEl.children) {
        const cTag = child.tagName.toLowerCase();
        if (cTag === 'li') {
          const liParts = [];
          for (const sub of child.childNodes) {
            const sTag = sub.nodeType === 1 ? sub.tagName.toLowerCase() : '';
            if (sTag === 'ul' || sTag === 'ol') {
              const nested = walkList(sub, sTag);
              if (nested) liParts.push('\n' + nested);
            } else {
              liParts.push(walkInline(sub));
            }
          }
          const cleanLine = liParts.join('').replace(/\n+/g, ' ').trim();
          const prefix = listTag === 'ol' ? `${idx++}. ` : '• ';
          items.push(prefix + cleanLine);
        } else if (cTag === 'ul' || cTag === 'ol') {
          items.push(walkList(child, cTag));
        }
      }
      return items.join('\n');
    };

    const blocks = [];
    for (const child of root.childNodes) {
      if (child.nodeType === 3) {
        const txt = (child.nodeValue || '').replace(/\u00A0/g, ' ');
        if (txt) blocks.push(txt);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        blocks.push((blocks.length && !blocks[blocks.length - 1].endsWith('\n') ? '\n' : '') + walkList(child, tag) + '\n');
      } else if (tag === 'div' || tag === 'p' || tag === 'blockquote') {
        if (child.childNodes.length === 1 && child.firstChild.nodeName === 'BR') {
          blocks.push('\n');
        } else {
          const line = [...child.childNodes].map(walkInline).join('').replace(/\n$/, '');
          blocks.push((blocks.length && !blocks[blocks.length - 1].endsWith('\n') ? '\n' : '') + line + '\n');
        }
      } else if (tag === 'br') {
        blocks.push('\n');
      } else {
        blocks.push(walkInline(child));
      }
    }

    return blocks
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+/, '')
      .replace(/\s+$/, '');
  }

  const nativeTaValueDesc = typeof HTMLTextAreaElement !== 'undefined'
    ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
    : null;

  window.DS.initRichTextEditors = function (root = document) {
    if (!root || !root.querySelectorAll) return;
    const textareas = root.querySelectorAll('textarea.input:not([data-no-richtext])');
    textareas.forEach(ta => {
      if (ta._dsRichEnhanced) return;
      ta._dsRichEnhanced = true;

      const isDisabled = Boolean(ta.disabled);
      const placeholder = ta.getAttribute('placeholder') || 'Write details here…';
      const customMinH = ta.style.minHeight || '';
      const initialVal = nativeTaValueDesc ? nativeTaValueDesc.get.call(ta) : ta.value;

      if (ta.hasAttribute('required')) {
        ta.dataset.wasRequired = '1';
        ta.removeAttribute('required');
      }

      const wrap = document.createElement('div');
      wrap.className = `ds-rt-wrap${isDisabled ? ' is-disabled' : ''}`;

      wrap.innerHTML = `
        <div class="ds-rt-toolbar" role="toolbar" aria-label="Text formatting">
          <button type="button" class="ds-rt-btn" data-rt-cmd="bold" ${isDisabled ? 'disabled' : ''} title="Bold (Ctrl+B)">
            <strong style="font-size:14px;font-weight:900">B</strong><span class="rt-lbl">Bold</span>
          </button>
          <button type="button" class="ds-rt-btn" data-rt-cmd="italic" ${isDisabled ? 'disabled' : ''} title="Italic (Ctrl+I)">
            <em style="font-family:Georgia,serif;font-size:14px;font-weight:700">I</em><span class="rt-lbl">Italic</span>
          </button>
          <button type="button" class="ds-rt-btn" data-rt-cmd="underline" ${isDisabled ? 'disabled' : ''} title="Underline (Ctrl+U)">
            <span style="text-decoration:underline;font-weight:800">U</span>
          </button>
          <span class="ds-rt-sep" aria-hidden="true"></span>
          <button type="button" class="ds-rt-btn" data-rt-cmd="insertUnorderedList" ${isDisabled ? 'disabled' : ''} title="Bullet points">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1.3" fill="currentColor"/><circle cx="4.5" cy="12" r="1.3" fill="currentColor"/><circle cx="4.5" cy="18" r="1.3" fill="currentColor"/></svg>
            <span class="rt-lbl">Bullets</span>
          </button>
          <button type="button" class="ds-rt-btn" data-rt-cmd="insertOrderedList" ${isDisabled ? 'disabled' : ''} title="Numbered list">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>
            <span class="rt-lbl">Numbered</span>
          </button>
          <span class="ds-rt-sep" aria-hidden="true"></span>
          <button type="button" class="ds-rt-btn" data-rt-cmd="removeFormat" ${isDisabled ? 'disabled' : ''} title="Clear formatting">
            <span style="font-size:12px;font-weight:700">Clear</span>
          </button>
          <span class="ds-rt-hint">Highlight text to format</span>
        </div>
        <div class="ds-rt-editor" contenteditable="${isDisabled ? 'false' : 'true'}" role="textbox" aria-multiline="true" data-placeholder="${esc(placeholder)}"></div>
      `;

      const editor = wrap.querySelector('.ds-rt-editor');
      if (customMinH) editor.style.minHeight = customMinH;

      ta.parentNode.insertBefore(wrap, ta);
      ta.classList.add('ds-rt-source');
      wrap.appendChild(ta);

      const updateEmptyClass = () => {
        const plain = (editor.textContent || '').replace(/\u200B/g, '').trim();
        const hasList = Boolean(editor.querySelector('li'));
        editor.classList.toggle('is-empty', !plain && !hasList);
      };

      const setRawValue = (val) => {
        if (nativeTaValueDesc) nativeTaValueDesc.set.call(ta, val);
      };
      const getRawValue = () => (nativeTaValueDesc ? nativeTaValueDesc.get.call(ta) : '');

      let internalSync = false;
      const syncFromEditor = () => {
        if (internalSync) return;
        internalSync = true;
        const serialized = serializeEditorNodes(editor);
        setRawValue(serialized);
        updateEmptyClass();
        internalSync = false;
      };

      const loadIntoEditor = (val) => {
        editor.innerHTML = formattedTextToEditorHtml(val);
        updateEmptyClass();
      };

      loadIntoEditor(initialVal);

      // Intercept programmatic .value reads/writes and .focus() so existing form helpers work seamlessly
      if (nativeTaValueDesc) {
        Object.defineProperty(ta, 'value', {
          configurable: true,
          get() {
            return getRawValue();
          },
          set(nextVal) {
            const str = nextVal == null ? '' : String(nextVal);
            setRawValue(str);
            if (!internalSync) {
              loadIntoEditor(str);
            }
          },
        });
      }

      ta.focus = () => {
        editor.focus();
        try {
          const range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch {}
      };

      if (ta.id) {
        document.querySelectorAll(`label[for="${CSS.escape ? CSS.escape(ta.id) : ta.id}"]`).forEach(lbl => {
          if (lbl._boundRtLabel) return;
          lbl._boundRtLabel = true;
          lbl.addEventListener('click', (ev) => {
            if (isDisabled) return;
            ev.preventDefault();
            editor.focus();
          });
        });
      }

      const refreshToolbarActive = () => {
        wrap.querySelectorAll('[data-rt-cmd]').forEach(btn => {
          const cmd = btn.dataset.rtCmd;
          if (cmd === 'removeFormat') return;
          let active = false;
          try { active = document.queryCommandState(cmd); } catch {}
          btn.classList.toggle('active', Boolean(active));
        });
      };

      wrap.querySelectorAll('[data-rt-cmd]').forEach(btn => {
        // Prevent focus/selection loss when clicking formatting toolbar buttons
        btn.addEventListener('mousedown', (ev) => ev.preventDefault());
        btn.addEventListener('click', () => {
          if (isDisabled) return;
          editor.focus();
          const cmd = btn.dataset.rtCmd;
          try {
            if (cmd === 'removeFormat') {
              document.execCommand('removeFormat', false, null);
              if (document.queryCommandState('insertUnorderedList')) document.execCommand('insertUnorderedList', false, null);
              if (document.queryCommandState('insertOrderedList')) document.execCommand('insertOrderedList', false, null);
            } else {
              document.execCommand(cmd, false, null);
            }
          } catch {}
          syncFromEditor();
          refreshToolbarActive();
        });
      });

      // Auto-convert "- ", "* ", "• ", or "1. " at start of line into live bullet/numbered lists
      editor.addEventListener('input', () => {
        try {
          const sel = window.getSelection();
          if (sel && sel.isCollapsed && sel.anchorNode && sel.anchorNode.nodeType === 3) {
            const txtNode = sel.anchorNode;
            const parentTag = txtNode.parentElement?.tagName?.toLowerCase() || '';
            if (parentTag !== 'li') {
              const txt = (txtNode.nodeValue || '').replace(/\u00A0/g, ' ');
              if (/^(?:[\-*•])\s$/.test(txt)) {
                txtNode.nodeValue = '';
                document.execCommand('insertUnorderedList', false, null);
              } else if (/^1[\.\)]\s$/.test(txt)) {
                txtNode.nodeValue = '';
                document.execCommand('insertOrderedList', false, null);
              }
            }
          }
        } catch {}
        syncFromEditor();
        refreshToolbarActive();
      });

      // Clean paste sanitizer: preserve Bold, Italic, Underline, Bullet & Numbered lists while stripping external fonts/colors
      editor.addEventListener('paste', (ev) => {
        if (isDisabled) return;
        ev.preventDefault();
        const htmlData = ev.clipboardData?.getData('text/html') || '';
        const textData = ev.clipboardData?.getData('text/plain') || '';
        let cleanFormatted = textData;
        if (htmlData) {
          try {
            const tmp = document.createElement('div');
            tmp.innerHTML = htmlData;
            tmp.querySelectorAll('script,style,meta,link').forEach(n => n.remove());
            const parsed = serializeEditorNodes(tmp);
            if (parsed) cleanFormatted = parsed;
          } catch {}
        }
        const safeHtml = formattedTextToEditorHtml(cleanFormatted);
        try {
          document.execCommand('insertHTML', false, safeHtml || esc(textData));
        } catch {
          document.execCommand('insertText', false, textData);
        }
        syncFromEditor();
      });

      editor.addEventListener('keyup', refreshToolbarActive);
      editor.addEventListener('mouseup', refreshToolbarActive);
      editor.addEventListener('blur', syncFromEditor);
    });
  };

  if (!window._dsRichMutationBound && typeof MutationObserver !== 'undefined') {
    window._dsRichMutationBound = true;
    let rtQueued = false;
    const obs = new MutationObserver(() => {
      if (rtQueued) return;
      rtQueued = true;
      requestAnimationFrame(() => {
        rtQueued = false;
        window.DS.initRichTextEditors(document);
      });
    });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        obs.observe(document.body, { childList: true, subtree: true });
      });
    }
  }

  // ── modal ──
  function openModal(html, opts = {}) {
    window.DS.closeActionMenus?.();
    const box = $('#modal-box');
    if (box) {
      box.classList.toggle('modal-lg', Boolean(opts && opts.wide));
      box.innerHTML = html;
      window.DS.initRichTextEditors(box);
    }
    $('#modal-root')?.classList.add('open');
  }
  function closeModal() {
    $('#modal-root')?.classList.remove('open');
    $('#modal-box')?.classList.remove('modal-lg');
  }
  $('#modal-root')?.addEventListener('click', (e) => { if (e.target.id === 'modal-root') closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#modal-root')?.classList.contains('open')) closeModal();
      else closeDrawer();
    }
  });
  window.DS.modal = { open: openModal, close: closeModal };

  window.DS.promptModal = function ({
    title = 'Input required',
    subtitle = '',
    label = 'Details',
    placeholder = '',
    type = 'text',
    multiline = false,
    defaultValue = '',
    required = true,
    minLength = 0,
    confirmLabel = 'Save',
    cancelLabel = 'Cancel',
  } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(val);
      };
      const fieldHtml = multiline
        ? `<textarea class="input" id="ds-prompt-input" placeholder="${esc(placeholder)}" ${required ? 'required' : ''}>${esc(defaultValue)}</textarea>`
        : `<input class="input" id="ds-prompt-input" type="${esc(type)}" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}" ${minLength ? `minlength="${minLength}"` : ''} ${required ? 'required' : ''}>`;

      openModal(`
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px">
          <div>
            <h2 style="margin:0;font-size:18px">${esc(title)}</h2>
            ${subtitle ? `<p class="muted small" style="margin:4px 0 0">${esc(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="btn sm ghost" id="ds-prompt-x" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <form id="ds-prompt-form" novalidate>
          <div class="field">
            <label class="label" for="ds-prompt-input">${esc(label)}</label>
            ${fieldHtml}
            <div class="form-error" id="ds-prompt-err" role="alert" aria-live="polite"></div>
          </div>
          <div style="display:flex;gap:10px;justify-content:flex-end">
            <button type="button" class="btn" id="ds-prompt-cancel">${esc(cancelLabel)}</button>
            <button type="submit" class="btn primary">${esc(confirmLabel)}</button>
          </div>
        </form>
      `);

      const input = $('#ds-prompt-input');
      const err = $('#ds-prompt-err');
      setTimeout(() => { input?.focus(); input?.select?.(); }, 10);

      $('#ds-prompt-x')?.addEventListener('click', () => finish(null));
      $('#ds-prompt-cancel')?.addEventListener('click', () => finish(null));
      $('#ds-prompt-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        err?.classList.remove('show');
        const val = (input?.value || '').trim();
        if (required && !val) {
          if (err) { err.textContent = `${label} is required.`; err.classList.add('show'); }
          input?.focus();
          return;
        }
        if (minLength && val.length < minLength) {
          if (err) { err.textContent = `Must be at least ${minLength} characters.`; err.classList.add('show'); }
          input?.focus();
          return;
        }
        finish(val);
      });
    });
  };

  window.DS.confirmModal = function ({
    title = 'Confirm action',
    message = 'Are you sure you want to continue?',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    isAlert = false,
  } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(val);
      };
      openModal(`
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:12px">
          <h2 style="margin:0;font-size:18px">${esc(title)}</h2>
          <button type="button" class="btn sm ghost" id="ds-conf-x" aria-label="Close" style="padding:4px 8px">✕</button>
        </div>
        <p class="small muted" style="margin-bottom:20px;line-height:1.55">${esc(message)}</p>
        <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap">
          <button type="button" class="btn" id="ds-conf-no">${esc(cancelLabel)}</button>
          <button type="button" class="btn ${isAlert ? 'alert' : 'primary'}" id="ds-conf-yes">${esc(confirmLabel)}</button>
        </div>
      `);
      $('#ds-conf-x')?.addEventListener('click', () => finish(false));
      $('#ds-conf-no')?.addEventListener('click', () => finish(false));
      $('#ds-conf-yes')?.addEventListener('click', () => finish(true));
      setTimeout(() => $('#ds-conf-yes')?.focus(), 10);
    });
  };

  window.DS.getInitials = function (name) {
    const parts = String(name || '').trim().split(/\s+/);
    if (!parts.length || !parts[0]) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  window.DS.showDetailsModal = function ({
    title,
    subtitle,
    badgeHtml,
    avatarInitials,
    iconHtml,
    rows,
    actions = [],
    wide = false,
  }) {
    const cleanActions = (actions || []).filter(Boolean);
    const indexedActions = cleanActions.map((a, idx) => ({ item: a, idx }));

    const isDestructive = (a) => typeof a === 'object' && a && /\balert\b/.test(String(a.className || ''));
    const leftActs = indexedActions.filter(({ item }) => isDestructive(item));
    const rightActs = indexedActions.filter(({ item }) => !isDestructive(item));

    const renderAct = ({ item: a, idx }) => {
      if (typeof a === 'string') return a;
      if (a.href) {
        return `<a class="btn sm ${esc(a.className || '')}" href="${esc(a.href)}" target="_blank" rel="noopener">${a.icon ? a.icon : ''}${esc(a.label)}</a>`;
      }
      return `<button type="button" class="btn sm ${esc(a.className || '')}" data-modal-act="${idx}">${a.icon ? a.icon : ''}${esc(a.label)}</button>`;
    };

    const isIdField = (lbl, val) => {
      if (!val || typeof val !== 'string') return false;
      const l = String(lbl || '').toLowerCase();
      return /\b(id|uuid)\b/.test(l) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
    };

    const hasHero = Boolean(avatarInitials || iconHtml);
    const headHtml = hasHero
      ? `
        <div class="modal-head">
          <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--ink-60)">Record details</div>
          <button type="button" class="btn sm ghost" onclick="window.DS.modal.close()" aria-label="Close" style="min-height:30px;padding:4px 8px;font-size:15px;line-height:1">✕</button>
        </div>
        <div class="details-hero">
          ${avatarInitials
            ? `<div class="details-hero-avatar">${esc(avatarInitials)}</div>`
            : `<div class="details-hero-icon">${iconHtml}</div>`}
          <div class="details-hero-meta">
            <div class="details-hero-title">${esc(title)}</div>
            ${subtitle ? `<div class="details-hero-sub">${esc(subtitle)}</div>` : ''}
            ${badgeHtml ? `<div class="details-hero-badges">${badgeHtml}</div>` : ''}
          </div>
        </div>
      `
      : `
        <div class="modal-head">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:18px;line-height:1.3">${esc(title)}</h2>
              ${badgeHtml || ''}
            </div>
            ${subtitle ? `<p class="muted small" style="margin:4px 0 0">${esc(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="btn sm ghost" onclick="window.DS.modal.close()" aria-label="Close" style="min-height:30px;padding:4px 8px;font-size:15px;line-height:1;flex-shrink:0">✕</button>
        </div>
      `;

    const rowsHtml = (rows || []).filter(Boolean).map((r, rIdx) => {
      const rawVal = r.value == null || r.value === '' ? '—' : r.value;
      if (!r.isHtml && isIdField(r.label, String(rawVal)) && rawVal !== '—') {
        return `
          <div class="details-row">
            <div class="details-label">${esc(r.label)}</div>
            <div class="details-val">
              <code class="mono-id">${esc(rawVal)}</code>
              <button type="button" class="btn sm ghost" data-copy-val="${esc(rawVal)}" style="min-height:26px;padding:2px 8px;font-size:11px">Copy</button>
            </div>
          </div>
        `;
      }
      const strVal = String(rawVal);
      const useRich = !r.isHtml && rawVal !== '—' && (strVal.length > 85 || r.block || window.DS.hasRichFormatting(strVal));
      return `
        <div class="details-row" data-row-idx="${rIdx}">
          <div class="details-label">${esc(r.label)}</div>
          <div class="details-val ${useRich ? 'is-rich' : ''}">${r.isHtml ? rawVal : (useRich ? window.DS.renderRichText(strVal) : esc(strVal))}</div>
        </div>
      `;
    }).join('');

    const html = `
      ${headHtml}
      <div class="details-sheet">
        ${rowsHtml}
      </div>
      <div class="details-footer">
        <div class="details-footer-left">
          ${leftActs.map(renderAct).join('')}
        </div>
        <div class="details-footer-right">
          ${rightActs.map(renderAct).join('')}
          <button type="button" class="btn sm" onclick="window.DS.modal.close()">Close</button>
        </div>
      </div>
    `;

    window.DS.modal.open(html, { wide });
    const box = $('#modal-box');
    box?.querySelectorAll('[data-copy-val]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.copyVal || '');
          toast('✓ Copied to clipboard');
        } catch {
          toast('Could not copy value', true);
        }
      });
    });
    cleanActions.forEach((a, idx) => {
      if (a && typeof a === 'object' && typeof a.onClick === 'function') {
        box?.querySelector(`[data-modal-act="${idx}"]`)?.addEventListener('click', async () => {
          closeModal();
          await a.onClick();
        });
      }
    });
  };

  window.DS.generateTempPassword = function () {
    const words = ['Nodaar', 'Team', 'Hub', 'Star', 'Peak', 'Core'];
    const w = words[Math.floor(Math.random() * words.length)];
    const num = String(Math.floor(1000 + Math.random() * 9000));
    return `${w}@${num}`;
  };

  window.DS.renderMemberPicker = function ({ id, people = [], selectedIds = [], emptyHint = 'No team members available.' } = {}) {
    const selSet = new Set(selectedIds || []);
    const activeCount = (people || []).filter(p => selSet.has(p.id)).length;
    if (!people.length) {
      return `<div class="empty" style="padding:18px"><div class="hint" style="margin:0">${esc(emptyHint)}</div></div>`;
    }
    return `
      <div class="picker-box" id="${esc(id)}-box">
        <div class="picker-head">
          <span class="tag brand" id="${esc(id)}-count">${activeCount} selected</span>
          <div class="picker-actions">
            <button type="button" class="btn sm ghost" data-pk-all="${esc(id)}" style="min-height:28px;padding:2px 8px;font-size:11.5px">Select all</button>
            <button type="button" class="btn sm ghost" data-pk-clear="${esc(id)}" style="min-height:28px;padding:2px 8px;font-size:11.5px">Clear</button>
          </div>
        </div>
        <div class="picker-search-wrap">
          <input type="search" class="picker-search" id="${esc(id)}-search" placeholder="Search members by name or email…" aria-label="Search members">
        </div>
        <div class="picker-list" id="${esc(id)}-list">
          ${people.map(p => {
            const nm = window.DS.nameOf(p);
            const checked = selSet.has(p.id) ? 'checked' : '';
            const searchTxt = `${nm} ${p.email || ''} ${p.access_level || ''}`.toLowerCase();
            return `
              <label class="picker-row" data-pk-search="${esc(searchTxt)}">
                <input type="checkbox" data-pk-item="${esc(id)}" value="${p.id}" ${checked}>
                <span class="picker-mini-avatar">${esc(window.DS.getInitials(nm))}</span>
                <span class="picker-row-info">
                  <span class="picker-row-name">${esc(nm)}</span>
                  <span class="picker-row-sub">${esc(p.email || '')}${p.access_level ? ' · ' + esc(p.access_level) : ''}</span>
                </span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
    `;
  };

  window.DS.bindMemberPicker = function (container, id) {
    const root = container || document;
    const box = root.querySelector(`#${id}-box`);
    if (!box) return { getSelected: () => [], setSelected: () => {} };

    const updateCount = () => {
      const n = box.querySelectorAll(`input[data-pk-item="${id}"]:checked`).length;
      const badge = box.querySelector(`#${id}-count`);
      if (badge) badge.textContent = `${n} selected`;
    };

    box.querySelector(`#${id}-search`)?.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      box.querySelectorAll('.picker-row').forEach(r => {
        r.style.display = !q || (r.dataset.pkSearch || '').includes(q) ? 'flex' : 'none';
      });
    });

    box.querySelector(`[data-pk-all="${id}"]`)?.addEventListener('click', () => {
      box.querySelectorAll('.picker-row').forEach(r => {
        if (r.style.display !== 'none') {
          const cb = r.querySelector(`input[data-pk-item="${id}"]`);
          if (cb) cb.checked = true;
        }
      });
      updateCount();
    });

    box.querySelector(`[data-pk-clear="${id}"]`)?.addEventListener('click', () => {
      box.querySelectorAll(`input[data-pk-item="${id}"]`).forEach(cb => { cb.checked = false; });
      updateCount();
    });

    box.addEventListener('change', (e) => {
      if (e.target.matches(`input[data-pk-item="${id}"]`)) updateCount();
    });

    return {
      getSelected: () => [...box.querySelectorAll(`input[data-pk-item="${id}"]:checked`)].map(cb => cb.value),
      setSelected: (ids) => {
        const set = new Set(ids || []);
        box.querySelectorAll(`input[data-pk-item="${id}"]`).forEach(cb => { cb.checked = set.has(cb.value); });
        updateCount();
      },
    };
  };

  // ── icons (inline SVG, no emoji) ──
  const I = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  window.DS.icons = {
    home: I('<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>'),
    report: I('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>'),
    tasks: I('<path d="M9 11l3 3 8-8"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>'),
    units: I('<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6"/>'),
    meeting: I('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
    bulb: I('<path d="M9 18h6M10 22h4M12 2a7 7 0 00-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0012 2z"/>'),
    score: I('<path d="M12 2l3 6.5 7 .8-5.2 4.7 1.4 7L12 17.5 5.8 21l1.4-7L2 9.3l7-.8z"/>'),
    library: I('<path d="M4 19.5A2.5 2.5 0 016.5 17H20V2H6.5A2.5 2.5 0 004 4.5v15z"/><path d="M4 19.5A2.5 2.5 0 006.5 22H20v-5"/>'),
    leave: I('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>'),
    chat: I('<path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>'),
    inbox: I('<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.5-6.9A2 2 0 0016.7 4H7.3a2 2 0 00-1.8 1.1z"/>'),
    users: I('<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>'),
    target: I('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>'),
    chart: I('<path d="M18 20V10M12 20V4M6 20v-6"/>'),
    folder: I('<path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>'),
    calendar: I('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
    edit: I('<path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>'),
    trash: I('<path d="M3 6h18"/><path d="M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
    eye: I('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'),
    plus: I('<path d="M12 5v14M5 12h14"/>'),
    userPlus: I('<path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/>'),
    key: I('<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.778 7.778 5.5 5.5 0 017.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>'),
    shield: I('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'),
    check: I('<path d="M20 6L9 17l-5-5"/>'),
    ban: I('<circle cx="12" cy="12" r="10"/><path d="M4.93 4.93l14.14 14.14"/>'),
    external: I('<path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/>'),
    dots: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="19" r="2.2"/></svg>`,
  };

  // ── Action Dropdown Menus (Three dots — Body Portal so sticky columns/scroll containers never clip or cover items) ──
  window.DS.renderActionMenu = function (actions = []) {
    const list = (actions || []).filter(Boolean);
    if (!list.length) return '';
    return `
      <div class="action-menu-wrap">
        <button class="action-dots-btn" type="button" aria-label="Actions" aria-haspopup="menu" aria-expanded="false" title="More actions">
          ${window.DS.icons.dots}
        </button>
        <div class="action-dropdown hidden" role="menu">
          ${list.map(a => {
            if (a.divider) return `<div class="action-divider" role="separator"></div>`;
            return `
              <button type="button" role="menuitem" class="action-item ${a.isAlert ? 'alert' : ''}" ${a.attrs || ''} ${a.disabled ? 'disabled' : ''} title="${esc(a.title || a.label || '')}">
                ${a.icon ? `<span class="action-item-icon">${a.icon}</span>` : ''}
                <span>${esc(a.label || '')}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  };

  window.DS.closeActionMenus = function () {
    document.querySelectorAll('.action-dropdown:not(.hidden)').forEach(d => {
      d.classList.add('hidden');
      const wrap = d._homeWrap;
      const btn = wrap?.querySelector('.action-dots-btn');
      if (btn) {
        btn.classList.remove('active');
        btn.setAttribute('aria-expanded', 'false');
      }
      wrap?.closest('td.col-actions')?.classList.remove('menu-open');
      if (wrap && document.body.contains(wrap)) {
        if (d.parentNode !== wrap) wrap.appendChild(d);
      } else if (d.parentNode) {
        d.parentNode.removeChild(d);
      }
    });
    document.querySelectorAll('td.col-actions.menu-open').forEach(td => td.classList.remove('menu-open'));
    document.querySelectorAll('.action-dots-btn.active').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-expanded', 'false');
    });
  };

  window.DS.initActionMenus = function (container = document) {
    const btns = container.querySelectorAll('.action-dots-btn');
    btns.forEach(btn => {
      if (btn._hasActionMenu) return;
      btn._hasActionMenu = true;
      const wrap = btn.closest('.action-menu-wrap');
      const initialDropdown = wrap?.querySelector('.action-dropdown');
      if (wrap && initialDropdown) {
        wrap._dropdownEl = initialDropdown;
        initialDropdown._homeWrap = wrap;
        initialDropdown.addEventListener('click', (ev) => {
          const item = ev.target.closest('.action-item');
          if (item && !item.disabled) {
            setTimeout(() => window.DS.closeActionMenus(), 0);
          }
        });
      }

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!wrap) return;
        const dropdown = wrap._dropdownEl || wrap.querySelector('.action-dropdown');
        if (!dropdown) return;

        const wasOpen = !dropdown.classList.contains('hidden');
        window.DS.closeActionMenus();
        if (wasOpen) return;

        dropdown._homeWrap = wrap;
        document.body.appendChild(dropdown);
        dropdown.classList.remove('hidden');
        btn.classList.add('active');
        btn.setAttribute('aria-expanded', 'true');
        wrap.closest('td.col-actions')?.classList.add('menu-open');

        // Measure after mounting on document.body so exact width/height are used
        const rect = btn.getBoundingClientRect();
        const dRect = dropdown.getBoundingClientRect();
        const dWidth = dRect.width || 216;
        const dHeight = dRect.height || 180;
        const pad = 12;

        dropdown.style.position = 'fixed';
        dropdown.style.zIndex = '10050';
        dropdown.style.right = 'auto';
        dropdown.style.bottom = 'auto';

        // Align right edge of menu with right edge of button, clamped to viewport
        let left = rect.right - dWidth;
        if (left < pad) left = pad;
        if (left + dWidth > window.innerWidth - pad) {
          left = Math.max(pad, window.innerWidth - dWidth - pad);
        }
        dropdown.style.left = `${Math.round(left)}px`;

        // Place below button unless there isn't enough room below, then flip above
        let top = rect.bottom + 6;
        if (top + dHeight > window.innerHeight - pad && rect.top - dHeight - 6 >= pad) {
          top = rect.top - dHeight - 6;
          dropdown.classList.add('drop-up');
        } else {
          if (top + dHeight > window.innerHeight - pad) {
            top = Math.max(pad, window.innerHeight - dHeight - pad);
          }
          dropdown.classList.remove('drop-up');
        }
        dropdown.style.top = `${Math.round(top)}px`;
      });
    });
  };

  if (!window._dsActionScrollBound) {
    window._dsActionScrollBound = true;
    window.addEventListener('scroll', (e) => {
      if (e.target && e.target.closest && e.target.closest('.action-dropdown')) return;
      window.DS.closeActionMenus();
    }, { passive: true, capture: true });
    window.addEventListener('resize', () => window.DS.closeActionMenus(), { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') window.DS.closeActionMenus();
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.action-dropdown') && !e.target.closest('.action-dots-btn')) {
      window.DS.closeActionMenus();
    }
  });

  // ── Table Pagination (default 10 items per page, user-adjustable 10 / 25 / 50) ──
  window.DS._pageSizes = window.DS._pageSizes || {};
  window.DS.getPageSize = function (pgKey, fallback = 10) {
    if (pgKey && window.DS._pageSizes[pgKey]) return window.DS._pageSizes[pgKey];
    return fallback;
  };

  window.DS.paginate = function (items, page = 1, pageSize = 10, pgKey = '') {
    const list = items || [];
    const effectiveSize = (pgKey && window.DS._pageSizes[pgKey]) ? window.DS._pageSizes[pgKey] : (pageSize || 10);
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / effectiveSize));
    const curPage = Math.min(Math.max(1, parseInt(page, 10) || 1), totalPages);
    const start = (curPage - 1) * effectiveSize;
    const end = Math.min(start + effectiveSize, total);
    const pagedItems = list.slice(start, end);

    function buildPageNums() {
      const pages = [];
      if (totalPages <= 7) {
        for (let i = 1; i <= totalPages; i++) pages.push(i);
      } else {
        pages.push(1);
        if (curPage > 3) pages.push('…');
        const s = Math.max(2, curPage - 1);
        const e = Math.min(totalPages - 1, curPage + 1);
        for (let i = s; i <= e; i++) pages.push(i);
        if (curPage < totalPages - 2) pages.push('…');
        pages.push(totalPages);
      }
      return pages.map(p => p === '…'
        ? `<span class="pg-ellipsis">…</span>`
        : `<button type="button" class="pg-num ${p === curPage ? 'active' : ''}" data-pg-target="${p}" ${p === curPage ? 'aria-current="page"' : ''}>${p}</button>`
      ).join('');
    }

    function renderBar(barKey = pgKey || 'pg') {
      const minThreshold = Math.min(10, effectiveSize);
      if (total <= minThreshold && totalPages <= 1) return '';
      return `
        <div class="table-pagination" data-pg-key="${esc(barKey)}">
          <div class="table-pagination-left">
            <div class="table-pagination-info">Showing <b>${total ? start + 1 : 0}–${end}</b> of <b>${total}</b> records</div>
            <label class="tiny muted" style="display:inline-flex;align-items:center;gap:6px">
              <span>Rows:</span>
              <select class="pg-size-select" data-pg-size="${esc(barKey)}" aria-label="Rows per page">
                ${[10, 25, 50].map(sz => `<option value="${sz}" ${effectiveSize === sz ? 'selected' : ''}>${sz} / page</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="table-pagination-btns">
            <button type="button" class="pg-num" data-pg-target="${curPage - 1}" ${curPage <= 1 ? 'disabled' : ''} title="Previous page">
              ← Prev
            </button>
            ${buildPageNums()}
            <button type="button" class="pg-num" data-pg-target="${curPage + 1}" ${curPage >= totalPages ? 'disabled' : ''} title="Next page">
              Next →
            </button>
          </div>
        </div>
      `;
    }

    return {
      items: pagedItems,
      totalPages,
      curPage,
      pageSize: effectiveSize,
      total,
      start,
      end,
      renderBar,
    };
  };

  window.DS.bindPagination = function (container, onPageChange) {
    if (!container) return;
    container.querySelectorAll('[data-pg-target]').forEach(b => {
      b.addEventListener('click', (e) => {
        e.preventDefault();
        if (b.disabled || b.classList.contains('active')) return;
        const p = parseInt(b.dataset.pgTarget, 10);
        if (p > 0 && typeof onPageChange === 'function') {
          onPageChange(p);
        }
      });
    });
    container.querySelectorAll('[data-pg-size]').forEach(sel => {
      sel.addEventListener('change', () => {
        const key = sel.dataset.pgSize || 'pg';
        const sz = parseInt(sel.value, 10) || 10;
        window.DS._pageSizes[key] = sz;
        if (typeof onPageChange === 'function') {
          onPageChange(1);
        }
      });
    });
  };

  // ── nav definitions ──
  const NAV = {
    member: [
      { group: 'Daily Focus' },
      { id: 'dashboard', label: 'My Day (Home)', icon: 'home' },
      { id: 'report', label: 'Daily report', icon: 'report', badge: 'reportDue' },
      { id: 'meetings', label: 'Meetings & attendance', icon: 'meeting', badge: 'meetingDue' },
      { id: 'tasks', label: 'My tasks', icon: 'tasks', badge: 'openTasks', badgeClass: 'subtle' },
      { id: 'ideas', label: 'Weekly idea & problem', icon: 'bulb' },
      { group: 'Team & Growth' },
      { id: 'channels', label: 'Team chat', icon: 'chat' },
      { id: 'units', label: 'My units & OKRs', icon: 'units' },
      { id: 'scores', label: 'My score sheet', icon: 'score' },
      { id: 'library', label: 'Library', icon: 'library' },
      { id: 'leave', label: 'Leave', icon: 'leave' },
    ],
    admin: [
      { group: 'Overview' },
      { id: 'dashboard', label: 'Dashboard', icon: 'home' },
      { id: 'review', label: 'Review queue', icon: 'inbox', badge: 'reviewCount' },
      { group: 'Manage Team' },
      { id: 'users', label: 'Users', icon: 'users' },
      { id: 'units', label: 'Units & roles', icon: 'units' },
      { id: 'meetings', label: 'Meetings & attendance', icon: 'meeting' },
      { id: 'tasks', label: 'Tasks & OKRs', icon: 'target' },
      { id: 'ideas', label: 'Ideas & problems', icon: 'bulb' },
      { group: 'Performance' },
      { id: 'scores', label: 'Scores & periods', icon: 'chart' },
      { id: 'calendar', label: 'Calendar & leave', icon: 'calendar' },
      { group: 'Shared' },
      { id: 'channels', label: 'Team chat', icon: 'chat' },
      { id: 'library', label: 'Library admin', icon: 'folder' },
    ],
  };
  window.DS.NAV = NAV;

  function closeDrawer() {
    $('#ds-mobile-drawer')?.classList.add('hidden');
    $('#ds-drawer-backdrop')?.classList.add('hidden');
  }
  window.DS.closeDrawer = closeDrawer;

  function renderUserBadge() {
    const name = S.profile?.full_name || S.user?.email || 'Team member';
    const sub = S.profile?.access_level ? `${S.profile.access_level} · ${S.profile?.email || ''}` : (S.user?.email || '');
    const initials = window.DS.getInitials(name);
    const html = `
      <div class="sidebar-avatar">${esc(initials)}</div>
      <div class="sidebar-user-meta">
        <div class="sidebar-user-name">${esc(name)}</div>
        <div class="sidebar-user-sub">${esc(sub)}</div>
      </div>
    `;
    ['#sidebar-user', '#drawer-user'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.innerHTML = html;
      el.setAttribute('data-tip', `${name} · My Profile`);
      el.setAttribute('title', `${name} (${S.profile?.access_level || 'Member'})`);
      el.classList.toggle('hidden', !S.user);
      if (sel === '#sidebar-user' && !el._boundUserProfile) {
        el._boundUserProfile = true;
        el.style.cursor = 'pointer';
        el.addEventListener('click', () => navigate('profile'));
      }
    });
    const isAdm = isAdminProfile();
    $('#sidebar-role-block')?.classList.toggle('hidden', !isAdm);
    $('#drawer-role-block')?.classList.toggle('hidden', !isAdm);
    $('#topbar-role-wrap')?.classList.toggle('hidden', !isAdm);
    $('#topbar-member-badge')?.classList.toggle('hidden', isAdm);
    $('#mobile-role-select')?.classList.toggle('hidden', !isAdm);
    $('#mobile-role-tag')?.classList.toggle('hidden', isAdm);

    // Sync Top Header user identity & date pill
    const tbAvatar = $('#topbar-user-avatar');
    const tbName = $('#topbar-user-name');
    const tbRole = $('#topbar-user-role');
    if (tbAvatar) tbAvatar.textContent = initials;
    if (tbName) tbName.textContent = name;
    if (tbRole) tbRole.textContent = isAdm ? (S.role === 'Admin' ? 'Administrator' : 'Admin (Member view)') : 'Team Member';
    const tbDate = $('#topbar-date-pill');
    if (tbDate) {
      tbDate.textContent = new Date().toLocaleDateString([], {
        timeZone: 'Africa/Lagos',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
  }

  function renderNav() {
    renderUserBadge();
    const nav = $('#ds-nav');
    const drawerNav = $('#ds-drawer-nav');
    const items = isAdmin() ? NAV.admin : NAV.member;
    const navHtml = items.map(it => it.group
      ? `<div class="nav-group-label">${it.group}</div>`
      : `<button class="nav-btn ${S.route === it.id ? 'active' : ''}" data-route="${it.id}" data-tip="${esc(it.label)}" title="${esc(it.label)}" type="button" aria-current="${S.route === it.id ? 'page' : 'false'}">${window.DS.icons[it.icon]}<span>${it.label}</span>${it.badge ? `<span class="nav-badge ${it.badgeClass || ''} hidden" data-nav-badge="${it.badge}" id="nav-${it.badge}"></span>` : ''}</button>`
    ).join('');

    if (nav) {
      nav.innerHTML = navHtml;
      $$('.nav-btn', nav).forEach(b => b.addEventListener('click', () => navigate(b.dataset.route)));
    }

    if (drawerNav) {
      drawerNav.innerHTML = navHtml;
      $$('.nav-btn', drawerNav).forEach(b => b.addEventListener('click', () => {
        closeDrawer();
        navigate(b.dataset.route);
      }));
    }

    $('#nav-notif')?.classList.toggle('active', S.route === 'notifications');
    $('#nav-profile')?.classList.toggle('active', S.route === 'profile');
    $('#drawer-profile')?.classList.toggle('active', S.route === 'profile');

    // Mobile drawer open/close
    const drawer = $('#ds-mobile-drawer');
    const backdrop = $('#ds-drawer-backdrop');
    const openBtn = $('#mobile-menu-btn');
    const closeBtn = $('#drawer-close-btn');

    function openDrawer() {
      drawer?.classList.remove('hidden');
      backdrop?.classList.remove('hidden');
    }

    if (openBtn && !openBtn._boundDrawer) {
      openBtn._boundDrawer = true;
      openBtn.addEventListener('click', openDrawer);
      closeBtn?.addEventListener('click', closeDrawer);
      backdrop?.addEventListener('click', closeDrawer);
    }

    // Mobile header role tag & notifications
    const mobileRoleTag = $('#mobile-role-tag');
    if (mobileRoleTag) mobileRoleTag.textContent = S.role;
    const mobileNotifBtn = $('#mobile-notif-btn');
    if (mobileNotifBtn && !mobileNotifBtn._boundNotif) {
      mobileNotifBtn._boundNotif = true;
      mobileNotifBtn.addEventListener('click', () => navigate('notifications'));
    }
    const drawerProfile = $('#drawer-profile');
    if (drawerProfile && !drawerProfile._boundProfile) {
      drawerProfile._boundProfile = true;
      drawerProfile.addEventListener('click', () => { closeDrawer(); navigate('profile'); });
    }
    const drawerLogout = $('#drawer-logout');
    if (drawerLogout && !drawerLogout._boundLogout) {
      drawerLogout._boundLogout = true;
      drawerLogout.addEventListener('click', () => { closeDrawer(); signOut(); });
    }

    // mobile tabbar (5 most-used daily destinations)
    const tb = $('#ds-tabbar');
    const tabs = isAdmin()
      ? [['dashboard','home','Home'],['review','inbox','Review'],['meetings','meeting','Meetings'],['users','users','Users'],['channels','chat','Chat']]
      : [['dashboard','home','Home'],['report','report','Report'],['meetings','meeting','Meetings'],['tasks','tasks','Tasks'],['channels','chat','Chat']];
    tb.innerHTML = tabs.map(([id, ic, lb]) =>
      `<button class="tb ${S.route === id ? 'active' : ''}" data-route="${id}" type="button" aria-label="${lb}">${window.DS.icons[ic]}<span>${lb}</span></button>`).join('');
    $$('.tb', tb).forEach(b => b.addEventListener('click', () => navigate(b.dataset.route)));

    // Role "View as" dropdowns (Top Header, Sidebar, Mobile Bar, Mobile Drawer)
    const setRole = (role) => {
      if (role === 'Admin' && !isAdminProfile()) return;
      if (role === S.role) return;
      S.role = role;
      const adminOnly = ['review', 'users', 'calendar'];
      const target = (role === 'Member' && adminOnly.includes(S.route)) ? 'dashboard' : S.route;
      navigate(target);
    };
    ['#topbar-role-select', '#sidebar-role-select', '#drawer-role-select', '#mobile-role-select'].forEach(sel => {
      const el = $(sel);
      if (!el) return;
      el.value = S.role;
      if (!el._boundRoleSelect) {
        el._boundRoleSelect = true;
        el.addEventListener('change', (e) => {
          const nextRole = e.target.value;
          if (sel === '#drawer-role-select') closeDrawer();
          setRole(nextRole);
        });
      }
    });
  }
  window.DS.renderNav = renderNav;

  // ── router ──
  const ROUTES = {}; // id -> {title, sub, render}
  const ROUTE_ALIASES = {
    reports: 'report',
    standup: 'report',
    task: 'tasks',
    meeting: 'meetings',
    idea: 'ideas',
    feedback: 'ideas',
    score: 'scores',
    unit: 'units',
    user: 'users',
    chat: 'channels',
  };
  window.DS.registerRoute = (id, def) => { ROUTES[id] = def; };

  async function navigate(rawId) {
    window.DS.closeActionMenus?.();
    const id = ROUTE_ALIASES[rawId] || rawId || 'dashboard';
    if (id !== 'channels') {
      document.body.classList.remove('chat-room-open');
      try { window.DS.cleanupChannelsRealtime?.(); } catch {}
    }
    document.body.dataset.route = id;
    S.route = id;
    const def = ROUTES[id] || ROUTES.dashboard;
    $('#page-title').textContent = def.title || '';
    $('#page-sub').textContent = def.sub || '';
    const action = def.action;
    $('#page-action').innerHTML = action ? (typeof action === 'function' ? action() : action) : '';

    // Update top workspace header breadcrumb
    const navItems = isAdmin() ? NAV.admin : NAV.member;
    let curGroup = isAdmin() ? 'Admin Workspace' : 'Member Workspace';
    let curLabel = def.title || 'Dashboard';
    let runningGroup = curGroup;
    for (const it of navItems) {
      if (it.group) runningGroup = it.group;
      else if (it.id === id) {
        curGroup = runningGroup;
        curLabel = it.label || def.title || curLabel;
        break;
      }
    }
    if (id === 'notifications') { curGroup = 'Account'; curLabel = 'Notifications'; }
    if (id === 'profile') { curGroup = 'Account'; curLabel = 'My Profile'; }
    const crumbGroupEl = $('#topbar-crumb-group');
    const crumbTitleEl = $('#topbar-crumb-title');
    if (crumbGroupEl) crumbGroupEl.textContent = curGroup;
    if (crumbTitleEl) crumbTitleEl.textContent = curLabel;

    renderNav();

    // Role preview banner when an Admin switches to Member mode
    let roleBanner = $('#ds-role-preview-banner');
    if (isAdminProfile() && S.role === 'Member' && id !== 'channels') {
      if (!roleBanner) {
        roleBanner = document.createElement('div');
        roleBanner.id = 'ds-role-preview-banner';
        roleBanner.className = 'role-mode-notice';
        const mainNarrow = $('#ds-main-narrow');
        const viewEl = $('#ds-view');
        if (mainNarrow && viewEl) mainNarrow.insertBefore(roleBanner, viewEl);
      }
      roleBanner.innerHTML = `
        <span>Viewing workspace in <b>Member mode</b> — you are seeing what team members see.</span>
        <button type="button" class="btn sm primary" id="return-admin-mode-btn">Switch back to Admin</button>
      `;
      roleBanner.classList.remove('hidden');
      $('#return-admin-mode-btn')?.addEventListener('click', () => {
        S.role = 'Admin';
        navigate(S.route);
      });
    } else if (roleBanner) {
      roleBanner.classList.add('hidden');
    }

    const view = $('#ds-view');
    view.innerHTML = `<div class="loading">Loading…</div>`;
    try {
      await def.render(view);
      window.DS.initActionMenus(view);
      window.DS.initRichTextEditors(view);
    } catch (e) {
      console.error(e);
      view.innerHTML = `<div class="empty"><div class="big">Something went wrong</div><div class="hint">${esc(e.message || e)}</div><button class="btn sm" style="margin-top:12px" onclick="DS.navigate('${id}')">Retry</button></div>`;
    }
    loadReviewBadge();
    loadMemberBadges();
    window.scrollTo({ top: 0 });
  }
  window.DS.navigate = navigate;

  // ── auth ──
  let authBound = false;
  function initAuth() {
    if (authBound) return;
    authBound = true;

    const emailInput = $('#li-email');
    const pwInput = $('#li-pass');
    const savedEmail = (typeof localStorage !== 'undefined' && localStorage.getItem('nodaar_auth_email')) || '';
    if (emailInput && !emailInput.value && savedEmail) {
      emailInput.value = savedEmail;
    }

    const toggleBtn = $('#toggle-pw-btn');
    toggleBtn?.addEventListener('click', () => {
      if (!pwInput) return;
      const isPw = pwInput.type === 'password';
      pwInput.type = isPw ? 'text' : 'password';
      toggleBtn.textContent = isPw ? 'Hide' : 'Show';
    });

    $('#login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailInput ? emailInput.value.trim() : '';
      const password = pwInput ? pwInput.value : '';
      if (!email || !password) {
        const err = $('#login-error');
        if (err) {
          err.textContent = 'Please enter both your work email and password.';
          err.classList.remove('hidden');
          err.classList.add('show');
        }
        return;
      }
      await executeSignIn(email, password);
    });
  }

  // Unified Sign Out
  async function signOut() {
    try {
      toast('Signing out…');
      closeDrawer();
      if (S.sb?.auth?.signOut) {
        await S.sb.auth.signOut();
      }
    } catch (err) {
      console.warn('[Nodaar] Sign out error:', err);
    } finally {
      S.user = null;
      S.session = null;
      S.profile = null;
      S.role = 'Member';

      // Clear token keys from localStorage so stale tokens do not persist
      try {
        if (typeof localStorage !== 'undefined') {
          const toRemove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('sb-') || k.includes('supabase.auth.token'))) {
              toRemove.push(k);
            }
          }
          toRemove.forEach(k => localStorage.removeItem(k));
        }
      } catch (_) {}

      $('#ds-app')?.classList.add('hidden');
      $('#ds-auth')?.classList.remove('hidden');

      const submitBtn = $('#login-submit-btn');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign in';
        submitBtn.style.background = '';
        submitBtn.style.borderColor = '';
        submitBtn.style.color = '';
      }
      const pwInput = $('#li-pass');
      if (pwInput) pwInput.value = '';
      const err = $('#login-error');
      if (err) {
        err.textContent = '';
        err.classList.add('hidden');
        err.classList.remove('show');
      }
      toast('Signed out successfully');
      setTimeout(() => {
        window.location.reload();
      }, 150);
    }
  }

  // Execute Sign In
  async function executeSignIn(email, password) {
    const err = $('#login-error');
    const submitBtn = $('#login-submit-btn');
    if (err) {
      err.classList.remove('show');
      err.classList.add('hidden');
      err.textContent = '';
    }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in…';
      submitBtn.style.background = '';
      submitBtn.style.borderColor = '';
      submitBtn.style.color = '';
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('nodaar_auth_email', email);
      }
      const client = S.sb;
      if (!client) throw new Error('Supabase client is not ready. Please refresh.');
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        if (err) {
          err.textContent = error.message;
          err.classList.remove('hidden');
          err.classList.add('show');
        }
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Sign in';
          submitBtn.style.background = '';
          submitBtn.style.borderColor = '';
          submitBtn.style.color = '';
        }
        toast(error.message, true);
        return;
      }
      toast('Successfully logged in');
      if (submitBtn) {
        submitBtn.textContent = '✓ Successfully logged in';
        submitBtn.style.background = '#166534';
        submitBtn.style.borderColor = '#166534';
        submitBtn.style.color = '#FFFFFF';
      }
      await boot(data?.session);
    } catch (e) {
      if (err) {
        err.textContent = e.message || 'Error signing in. Please check your network connection.';
        err.classList.remove('hidden');
        err.classList.add('show');
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign in';
        submitBtn.style.background = '';
        submitBtn.style.borderColor = '';
        submitBtn.style.color = '';
      }
      toast(e.message || 'Error signing in', true);
    }
  }

  async function fetchProfile() {
    try {
      const { data, error } = await sb.from('profiles').select('*').eq('id', S.user.id).maybeSingle();
      if (error) {
        console.warn('[Nodaar] Profile fetch warning:', error.message);
      }
      S.profile = data || { id: S.user.id, email: S.user.email, access_level: 'Member', full_name: S.user.email };
    } catch (err) {
      console.warn('[Nodaar] Profile fetch exception:', err);
      S.profile = { id: S.user.id, email: S.user.email, access_level: 'Member', full_name: S.user.email };
    }
  }

  let appEventsBound = false;
  function bindAppEvents() {
    if (appEventsBound) return;
    appEventsBound = true;

    $('#pw-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#pw-error');
      if (err) err.classList.remove('show');
      const p1 = $('#pw1')?.value;
      const p2 = $('#pw2')?.value;
      if (!p1 || p1.length < 6) {
        if (err) { err.textContent = 'Password must be at least 6 characters.'; err.classList.add('show'); }
        return;
      }
      if (p1 !== p2) {
        if (err) { err.textContent = 'Passwords do not match.'; err.classList.add('show'); }
        return;
      }
      const { error } = await sb.auth.updateUser({ password: p1 });
      if (error) {
        if (err) { err.textContent = error.message; err.classList.add('show'); }
        return;
      }
      await sb.from('profiles').update({ must_change_password: false }).eq('id', S.user.id);
      S.profile.must_change_password = false;
      $('#pw-modal')?.classList.remove('open');
      toast('Password updated.');
    });

    $('#pw-signout-btn')?.addEventListener('click', () => {
      $('#pw-modal')?.classList.remove('open');
      signOut();
    });

    $('#nav-logout')?.addEventListener('click', () => signOut());
    $('#nav-profile')?.addEventListener('click', () => navigate('profile'));
    $('#nav-notif')?.addEventListener('click', () => navigate('notifications'));
    $('#topbar-notif-btn')?.addEventListener('click', () => navigate('notifications'));
    $('#topbar-sidebar-btn')?.addEventListener('click', () => window.DS.toggleSidebar?.());

    // Topbar user dropdown menu
    const tbUserBtn = $('#topbar-user-btn');
    const tbUserMenu = $('#topbar-user-menu');
    const closeTbMenu = () => {
      tbUserMenu?.classList.add('hidden');
      tbUserBtn?.setAttribute('aria-expanded', 'false');
    };
    tbUserBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = tbUserMenu?.classList.contains('hidden');
      closeTbMenu();
      if (willOpen) {
        tbUserMenu?.classList.remove('hidden');
        tbUserBtn.setAttribute('aria-expanded', 'true');
      }
    });
    $('#topbar-go-profile')?.addEventListener('click', () => { closeTbMenu(); navigate('profile'); });
    $('#topbar-go-notif')?.addEventListener('click', () => { closeTbMenu(); navigate('notifications'); });
    $('#topbar-go-logout')?.addEventListener('click', () => { closeTbMenu(); signOut(); });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#topbar-user-wrap')) closeTbMenu();
    });

    initSidebarCollapse();
  }

  // ── Desktop Collapsible Sidebar + Floating Tooltips ──
  const SIDEBAR_STORAGE_KEY = 'nodaar_sidebar_collapsed';
  function applySidebarCollapsedState(collapsed) {
    const isCol = Boolean(collapsed);
    document.body.classList.toggle('sidebar-collapsed', isCol);
    const btn = $('#sidebar-collapse-btn');
    if (btn) {
      const lbl = isCol ? 'Expand sidebar' : 'Collapse sidebar';
      btn.setAttribute('aria-expanded', String(!isCol));
      btn.setAttribute('aria-label', lbl);
      btn.setAttribute('data-tip', lbl);
      btn.setAttribute('title', lbl);
    }
    if (!isCol) {
      $('#ds-side-tooltip')?.classList.add('hidden');
    }
  }

  window.DS.toggleSidebar = function (forceState) {
    const next = typeof forceState === 'boolean'
      ? forceState
      : !document.body.classList.contains('sidebar-collapsed');
    applySidebarCollapsedState(next);
    try { localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0'); } catch {}
  };

  let sidebarCollapseBound = false;
  function initSidebarCollapse() {
    let initialCollapsed = false;
    try { initialCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'; } catch {}
    applySidebarCollapsedState(initialCollapsed);

    if (sidebarCollapseBound) return;
    sidebarCollapseBound = true;

    $('#sidebar-collapse-btn')?.addEventListener('click', () => {
      window.DS.toggleSidebar();
    });

    // Floating unclipped tooltip when sidebar is collapsed
    let tipEl = $('#ds-side-tooltip');
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = 'ds-side-tooltip';
      tipEl.className = 'ds-side-tooltip hidden';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
    }

    const sideEl = $('#ds-sidebar');
    const hideTip = () => tipEl?.classList.add('hidden');

    sideEl?.addEventListener('mouseover', (e) => {
      if (!document.body.classList.contains('sidebar-collapsed') || window.innerWidth <= 900) {
        hideTip();
        return;
      }
      const target = e.target.closest('[data-tip]');
      if (!target || !sideEl.contains(target)) {
        hideTip();
        return;
      }
      const text = target.getAttribute('data-tip');
      if (!text) { hideTip(); return; }
      tipEl.textContent = text;
      tipEl.classList.remove('hidden');
      const rect = target.getBoundingClientRect();
      const tRect = tipEl.getBoundingClientRect();
      const top = Math.max(8, Math.min(window.innerHeight - tRect.height - 8, rect.top + (rect.height - tRect.height) / 2));
      tipEl.style.left = `${Math.round(rect.right + 10)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    });
    sideEl?.addEventListener('mouseleave', hideTip);
    sideEl?.addEventListener('scroll', hideTip, { passive: true });
    sideEl?.addEventListener('click', hideTip);
  }

  let isBooting = false;
  async function boot(forcedSession) {
    if (isBooting && !forcedSession) return;
    isBooting = true;
    initAuth();
    const client = S.sb;
    if (!client) {
      console.warn('[Nodaar] Supabase client not ready yet');
      isBooting = false;
      return;
    }
    try {
      let session = forcedSession;
      if (!session) {
        const { data: sessData, error: sessErr } = await client.auth.getSession();
        if (sessErr || !sessData?.session) {
          $('#ds-auth')?.classList.remove('hidden');
          $('#ds-app')?.classList.add('hidden');
          const submitBtn = $('#login-submit-btn');
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign in';
            submitBtn.style.background = '';
            submitBtn.style.borderColor = '';
          }
          isBooting = false;
          return;
        }
        session = sessData.session;
      }
      S.user = session.user;
      S.session = session;
      await fetchProfile();
      if (S.profile?.active === false) {
        await signOut();
        const err = $('#login-error');
        if (err) {
          err.textContent = 'This account has been deactivated. Contact an admin.';
          err.classList.remove('hidden');
          err.classList.add('show');
        }
        isBooting = false;
        return;
      }
      $('#ds-auth')?.classList.add('hidden');
      $('#ds-app')?.classList.remove('hidden');
      if (S.profile?.must_change_password) {
        $('#pw-modal')?.classList.add('open');
      }
  const DEMO_CUTOFF_ISO = '2026-12-26T08:40:00Z';
  const LEGACY_DEMO_CHANNELS = ['engineering-tech', 'product-design', 'growth-marketing', 'executive-leadership'];
  window.DS.LEGACY_DEMO_CHANNELS = LEGACY_DEMO_CHANNELS;

  // Purges demo / operational activity records while preserving real users, 3 core units, roles, channels, and score criteria.
  // When cutoffIso is supplied, ONLY records created before cutoffIso are removed (safe to run automatically on Admin boot).
  window.DS.purgeWorkspaceRecords = async function ({ cutoffIso = null } = {}) {
    if (!isAdminProfile()) return { ok: false, reason: 'not_admin' };
    const safe = async (promise) => { try { await promise; } catch {} };

    // 1. Try atomic SECURITY DEFINER RPC first (handles all tables including RLS-protected ones once schema.v16 is applied)
    let rpcSucceeded = false;
    try {
      const { error } = await sb.rpc('admin_purge_demo_records', { p_cutoff: cutoffIso });
      if (!error) rpcSucceeded = true;
    } catch {}

    // 2. Client-side Admin fallback across every table (works immediately even before schema.v16 is applied in SQL Editor)
    if (!rpcSucceeded) {
      if (!cutoffIso) {
        const neqNil = '00000000-0000-0000-0000-000000000000';
        await Promise.allSettled([
          safe(sb.from('task_updates').delete().neq('id', neqNil)),
          safe(sb.from('task_assignees').delete().neq('user_id', neqNil)),
          safe(sb.from('meeting_attendance').delete().neq('id', neqNil)),
          safe(sb.from('meeting_participants').delete().neq('id', neqNil)),
          safe(sb.from('key_results').delete().neq('id', neqNil)),
          safe(sb.from('library_grants').delete().neq('id', neqNil)),
          safe(sb.from('channel_updates').delete().neq('id', neqNil)),
          safe(sb.from('daily_reports').delete().neq('id', neqNil)),
          safe(sb.from('weekly_feedback').delete().neq('id', neqNil)),
          safe(sb.from('weekly_scores').delete().neq('id', neqNil)),
          safe(sb.from('monthly_scores').delete().neq('id', neqNil)),
          safe(sb.from('leave_requests').delete().neq('id', neqNil)),
          safe(sb.from('calendar_events').delete().neq('id', neqNil)),
          safe(sb.from('notifications').delete().neq('id', neqNil)),
          safe(sb.from('audit_log').delete().gte('created_at', '1970-01-01T00:00:00Z')),
        ]);
        await Promise.allSettled([
          safe(sb.from('tasks').delete().neq('id', neqNil)),
          safe(sb.from('okrs').delete().neq('id', neqNil)),
          safe(sb.from('meetings').delete().neq('id', neqNil)),
          safe(sb.from('library_items').delete().neq('id', neqNil)),
        ]);
      } else {
        await Promise.allSettled([
          safe(sb.from('task_updates').delete().lt('created_at', cutoffIso)),
          safe(sb.from('meeting_attendance').delete().lt('created_at', cutoffIso)),
          safe(sb.from('meeting_attendance').delete().lt('reviewed_at', cutoffIso)),
          safe(sb.from('meeting_participants').delete().lt('created_at', cutoffIso)),
          safe(sb.from('key_results').delete().lt('created_at', cutoffIso)),
          safe(sb.from('channel_updates').delete().lt('created_at', cutoffIso)),
          safe(sb.from('daily_reports').delete().lt('submitted_at', cutoffIso)),
          safe(sb.from('weekly_feedback').delete().lt('created_at', cutoffIso)),
          safe(sb.from('weekly_scores').delete().lt('scored_at', cutoffIso)),
          safe(sb.from('monthly_scores').delete().lt('scored_at', cutoffIso)),
          safe(sb.from('leave_requests').delete().lt('created_at', cutoffIso)),
          safe(sb.from('calendar_events').delete().lt('created_at', cutoffIso)),
          safe(sb.from('notifications').delete().lt('created_at', cutoffIso)),
          safe(sb.from('audit_log').delete().lt('created_at', cutoffIso)),
        ]);
        await Promise.allSettled([
          safe(sb.from('tasks').delete().lt('created_at', cutoffIso)),
          safe(sb.from('okrs').delete().lt('created_at', cutoffIso)),
          safe(sb.from('meetings').delete().lt('created_at', cutoffIso)),
          safe(sb.from('library_items').delete().lt('created_at', cutoffIso)),
        ]);
      }

      // Remove legacy demo department channels & fake WhatsApp seed groups
      await Promise.allSettled([
        safe(sb.from('channels').delete().in('name', LEGACY_DEMO_CHANNELS)),
        safe(sb.from('whatsapp_groups').delete().in('id', ['wa_all_team', 'wa_engineering', 'wa_design', 'wa_marketing', 'wa_executive'])),
        safe(sb.from('periods').delete().lt('end_date', '2026-12-01')),
      ]);
    }

    // Clear any local browser draft / clock-in remnants when doing a full clear or first v4.6 demo purge
    if (!cutoffIso || !localStorage.getItem('nodaar_demo_purged_v46')) {
      try {
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('nodaar_draft_report_') || k.startsWith('nodaar_meeting_clockin_'))) {
            toRemove.push(k);
          }
        }
        toRemove.forEach(k => localStorage.removeItem(k));
      } catch {}
    }

    await safe(window.DS.ensureActivePeriods?.());
    return { ok: true, rpcSucceeded };
  };

  async function autoPurgePreLaunchDemoRecords() {
    if (!isAdminProfile()) return;
    const flagKey = 'nodaar_demo_purged_v46';
    try {
      const res = await window.DS.purgeWorkspaceRecords({ cutoffIso: DEMO_CUTOFF_ISO });
      if (res?.rpcSucceeded) {
        localStorage.setItem(flagKey, 'rpc');
      } else if (!localStorage.getItem(flagKey)) {
        localStorage.setItem(flagKey, 'client');
      }
    } catch {}
  }

      if (isAdminProfile()) {
        S.role = 'Admin';
        if (localStorage.getItem('nodaar_demo_purged_v46') !== 'rpc') {
          await autoPurgePreLaunchDemoRecords();
        }
      } else {
        S.role = 'Member';
      }
      bindAppEvents();
      navigate(S.route || 'dashboard');
      loadNotifBadge();
    } catch (e) {
      console.error('[Nodaar] Boot error:', e);
      const submitBtn = $('#login-submit-btn');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign in';
        submitBtn.style.background = '';
        submitBtn.style.borderColor = '';
        submitBtn.style.color = '';
      }
      const err = $('#login-error');
      if (err) {
        err.textContent = e.message || 'Error initializing workspace. Please try again.';
        err.classList.remove('hidden');
        err.classList.add('show');
      }
      $('#ds-auth')?.classList.remove('hidden');
      $('#ds-app')?.classList.add('hidden');
    } finally {
      isBooting = false;
    }
  }

  async function loadNotifBadge() {
    if (!S.user) return;
    const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', S.user.id).eq('read', false);
    ['#notif-badge', '#mobile-notif-badge', '#topbar-notif-badge'].forEach((sel) => {
      const b = $(sel);
      if (!b) return;
      b.textContent = count || 0;
      b.classList.toggle('hidden', !count);
    });
  }
  window.DS.loadNotifBadge = loadNotifBadge;

  function setNavBadgeVal(key, text, isHidden) {
    $$(`[data-nav-badge="${key}"]`).forEach(el => {
      el.textContent = text || '';
      el.classList.toggle('hidden', Boolean(isHidden));
    });
  }

  // pending-review count for the admin sidebar badge (includes daily reports, ideas/problems, AND post-meeting attendance reports!)
  async function loadReviewBadge() {
    if (!isAdmin()) { setNavBadgeVal('reviewCount', '', true); return; }
    try {
      const [{ count: dr }, { count: fb }, mergedMtg] = await Promise.all([
        sb.from('daily_reports').select('id', { count: 'exact', head: true }).eq('status', 'Submitted'),
        sb.from('weekly_feedback').select('id', { count: 'exact', head: true }).in('status', ['Submitted', 'Open']),
        window.DS.loadMergedMeetingReports(),
      ]);
      const mtgPending = (mergedMtg || []).filter(m => m.hasSubmittedReport && !m.scored).length;
      const n = (dr || 0) + (fb || 0) + mtgPending;
      setNavBadgeVal('reviewCount', String(n), !n);
    } catch (e) { setNavBadgeVal('reviewCount', '', true); }
  }
  window.DS.loadReviewBadge = loadReviewBadge;

  // Live action badges for Team Members (Daily report due, Post-meeting report needed, Open tasks)
  async function loadMemberBadges() {
    if (!S.user || isAdmin()) return;
    try {
      const date = todayLagos();
      const [repRes, unitsRes, mtgRes, mergedAtt] = await Promise.all([
        sb.from('daily_reports').select('id,status').eq('user_id', S.user.id).eq('report_date', date).maybeSingle(),
        sb.from('unit_members').select('unit_id').eq('user_id', S.user.id),
        sb.from('meetings').select('id,starts_at,ends_at,meeting_date,start_time,end_time,unit_id').order('starts_at', { ascending: false }).limit(25),
        window.DS.loadMergedMeetingReports(),
      ]);

      // 1. Daily report due badge
      const needsRep = !repRes.data || repRes.data.status === 'Rejected';
      setNavBadgeVal('reportDue', repRes.data?.status === 'Rejected' ? 'Fix' : 'Due', !needsRep);

      // 2. Meetings needing attendance report or live right now
      const myUnitSet = new Set((unitsRes.data || []).map(u => u.unit_id));
      const myAttSet = new Set((mergedAtt || []).filter(a => a.user_id === S.user.id && a.hasSubmittedReport).map(a => a.meeting_id));
      const recentCutoff = Date.now() - 14 * 86400000; // last 14 days
      const actionMeetings = (mtgRes.data || []).filter(m => {
        if (m.unit_id && !myUnitSet.has(m.unit_id)) return false;
        const ph = window.DS.meetingPhase(m);
        if (ph.phase === 'live') return true;
        if (ph.phase === 'ended' && ph.endMs >= recentCutoff && !myAttSet.has(m.id)) return true;
        return false;
      });
      setNavBadgeVal('meetingDue', String(actionMeetings.length), !actionMeetings.length);

      // 3. Open tasks count (direct + unit tasks)
      const [taRes, directTasksRes] = await Promise.all([
        sb.from('task_assignees').select('task_id').eq('user_id', S.user.id),
        sb.from('tasks').select('id,status,assignee_id,unit_id'),
      ]);
      const taSet = new Set((taRes.data || []).map(x => x.task_id));
      const openTasks = (directTasksRes.data || []).filter(t =>
        String(t.status || '').toLowerCase() !== 'done' &&
        (t.assignee_id === S.user.id || taSet.has(t.id) || (t.unit_id && myUnitSet.has(t.unit_id)))
      );
      setNavBadgeVal('openTasks', String(openTasks.length), !openTasks.length);
    } catch {}
  }
  window.DS.loadMemberBadges = loadMemberBadges;

  // register shared routes
  window.DS.registerRoute('notifications', { title: 'Notifications', sub: 'Score, report, leave, meeting and announcement updates', render: window.renderNotifications || (async (v) => { v.innerHTML = '<div class="loading">Loading…</div>'; if (window.renderNotifications) await window.renderNotifications(v); }) });
  window.DS.registerRoute('profile', { title: 'Profile', sub: 'Your account details', render: window.renderProfilePage || (async (v) => { v.innerHTML = '<div class="loading">Loading…</div>'; if (window.renderProfilePage) await window.renderProfilePage(v); }) });

  window.DS.boot = boot;
  window.DS.initAuth = initAuth;

  sb.auth?.onAuthStateChange?.((event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      S.user = null;
      S.session = null;
      S.profile = null;
      S.role = 'Member';
      $('#ds-app')?.classList.add('hidden');
      $('#ds-auth')?.classList.remove('hidden');
      const submitBtn = $('#login-submit-btn');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign in';
        submitBtn.style.background = '';
        submitBtn.style.borderColor = '';
        submitBtn.style.color = '';
      }
    } else if (event === 'SIGNED_IN' && session) {
      if (!$('#ds-app') || $('#ds-app').classList.contains('hidden')) {
        boot(session);
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initAuth();
      boot();
    });
  } else {
    initAuth();
    boot();
  }
})();
