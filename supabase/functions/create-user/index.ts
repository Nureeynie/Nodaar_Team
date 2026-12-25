// Supabase Edge Function: Create, Update, Reset Password, or Delete a team user (service role).
// Deploy:  supabase functions deploy create-user
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonRes(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(supabaseUrl, serviceRoleKey);

    // Verify caller is an authenticated Admin when Authorization bearer token is present
    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (token) {
      const { data: callerData } = await admin.auth.getUser(token);
      if (callerData?.user) {
        const { data: callerProf } = await admin
          .from('profiles')
          .select('access_level, active')
          .eq('id', callerData.user.id)
          .maybeSingle();
        if (!callerProf || callerProf.access_level !== 'Admin' || callerProf.active === false) {
          return jsonRes({ error: 'Only active administrators can manage users.' }, 403);
        }
      }
    }

    const body = await req.json();
    const action = body.action || 'create';

    // ── ACTION: UPDATE USER (Auth email/metadata + profile) ──
    if (action === 'update') {
      const { user_id, email, full_name, phone, role, access_level, active, must_change_password } = body;
      if (!user_id) return jsonRes({ error: 'user_id is required.' }, 400);

      const authPatch: Record<string, unknown> = {
        user_metadata: { full_name, role, access_level },
      };
      if (email) {
        authPatch.email = email;
        authPatch.email_confirm = true;
      }
      const { error: authErr } = await admin.auth.admin.updateUserById(user_id, authPatch);
      if (authErr) return jsonRes({ error: authErr.message }, 400);

      const profPatch: Record<string, unknown> = {};
      if (email !== undefined) profPatch.email = email;
      if (full_name !== undefined) profPatch.full_name = full_name;
      if (phone !== undefined) profPatch.phone = phone;
      if (role !== undefined) profPatch.role = role;
      if (access_level !== undefined) profPatch.access_level = access_level;
      if (active !== undefined) profPatch.active = active;
      if (must_change_password !== undefined) profPatch.must_change_password = must_change_password;

      const { error: profErr } = await admin.from('profiles').update(profPatch).eq('id', user_id);
      if (profErr) return jsonRes({ error: profErr.message }, 400);

      return jsonRes({ ok: true });
    }

    // ── ACTION: RESET PASSWORD ──
    if (action === 'reset_password') {
      const { user_id, password } = body;
      if (!user_id || !password || String(password).length < 6) {
        return jsonRes({ error: 'user_id and a password of at least 6 characters are required.' }, 400);
      }
      const { error: authErr } = await admin.auth.admin.updateUserById(user_id, { password });
      if (authErr) return jsonRes({ error: authErr.message }, 400);
      await admin.from('profiles').update({ must_change_password: true }).eq('id', user_id);
      return jsonRes({ ok: true });
    }

    // ── ACTION: DELETE USER ──
    if (action === 'delete') {
      const { user_id } = body;
      if (!user_id) return jsonRes({ error: 'user_id is required.' }, 400);

      // Clean nullable non-cascading foreign keys
      await Promise.allSettled([
        admin.from('units').update({ lead_id: null }).eq('lead_id', user_id),
        admin.from('tasks').update({ assignee_id: null }).eq('assignee_id', user_id),
        admin.from('tasks').update({ created_by: null }).eq('created_by', user_id),
        admin.from('task_assignees').update({ assigned_by: null }).eq('assigned_by', user_id),
        admin.from('daily_reports').update({ reviewed_by: null }).eq('reviewed_by', user_id),
        admin.from('leave_requests').update({ reviewed_by: null }).eq('reviewed_by', user_id),
        admin.from('periods').update({ locked_by: null }).eq('locked_by', user_id),
        admin.from('weekly_scores').update({ scored_by: null }).eq('scored_by', user_id),
        admin.from('monthly_scores').update({ scored_by: null }).eq('scored_by', user_id),
        admin.from('meetings').update({ organizer_id: null }).eq('organizer_id', user_id),
        admin.from('meeting_attendance').update({ reviewed_by: null }).eq('reviewed_by', user_id),
        admin.from('weekly_feedback').update({ reviewed_by: null }).eq('reviewed_by', user_id),
        admin.from('okrs').update({ owner_id: null }).eq('owner_id', user_id),
        admin.from('library_items').update({ added_by: null }).eq('added_by', user_id),
        admin.from('audit_log').update({ actor_id: null }).eq('actor_id', user_id),
      ]);

      await admin.from('profiles').delete().eq('id', user_id);
      const { error: delErr } = await admin.auth.admin.deleteUser(user_id);
      if (delErr) return jsonRes({ error: delErr.message }, 400);
      return jsonRes({ ok: true });
    }

    // ── DEFAULT ACTION: CREATE USER ──
    const { email, password, full_name, phone, role, role_id, access_level, unit_id, unit_ids, position_title } = body;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name, role, access_level },
    });
    if (error) return jsonRes({ error: error.message }, 400);

    if (data.user) {
      await admin.from('profiles').upsert({
        id: data.user.id,
        email,
        full_name,
        phone: phone || null,
        role: position_title || role || 'Member',
        role_id: role_id || null,
        access_level: access_level || 'Member',
        must_change_password: true,
        active: true,
      });

      // Handle unit placements if supplied
      const targetUnits: string[] = Array.isArray(unit_ids)
        ? unit_ids.filter(Boolean)
        : (unit_id ? [unit_id] : []);

      if (targetUnits.length) {
        let posId: string | null = null;
        if (position_title && String(position_title).trim()) {
          const cleanPos = String(position_title).trim();
          const { data: existingPos } = await admin.from('positions').select('id').eq('title', cleanPos).maybeSingle();
          if (existingPos?.id) {
            posId = existingPos.id;
          } else {
            const { data: newPos } = await admin.from('positions').insert({ title: cleanPos }).select('id').single();
            posId = newPos?.id || null;
          }
        }
        const memberRows = targetUnits.map((uid) => ({
          user_id: data.user.id,
          unit_id: uid,
          position_id: posId,
        }));
        await admin.from('unit_members').upsert(memberRows, { onConflict: 'user_id,unit_id' });
      }
    }

    return jsonRes({ ok: true, user: data.user });
  } catch (e) {
    return jsonRes({ error: String(e) }, 500);
  }
});
