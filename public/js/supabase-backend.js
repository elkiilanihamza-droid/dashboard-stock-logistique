/* Connexion Supabase : seules l’URL et la clé publique figurent dans config.js.
   Les droits réels sont appliqués par les politiques RLS de la base. */
(function () {
  'use strict';
  const cfg = window.PILOTAGE_CONFIG || {};
  let sb = null, session = null, profile = null, freshLogin = false;
  const $ = s => document.querySelector(s);
  const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CHUNK_ROWS = 500;
  const INACTIVITY_MS = 30 * 60 * 1000;
  let inactivityTimer = null;
  const isInviteUrl = () => new URL(location.href).searchParams.get('type') === 'invite' ||
    /(?:^|&)type=invite(?:&|$)/.test(location.hash.slice(1));
  const isRecoveryUrl = () => {
    const url = new URL(location.href);
    return url.searchParams.get('recovery') === '1' || url.searchParams.has('error_code') ||
      /(?:^|&)type=recovery(?:&|$)/.test(location.hash.slice(1)) || isInviteUrl();
  };
  function fail(msg) { throw new Error(msg); }
  function timeoutFetch(input, init) {
    const controller = new AbortController(), signal = init && init.signal;
    const timer = setTimeout(() => controller.abort(), 20000);
    let onAbort;
    if (signal) {
      if (signal.aborted) controller.abort();
      else { onAbort = () => controller.abort(); signal.addEventListener('abort', onAbort, { once: true }); }
    }
    return window.fetch(input, Object.assign({}, init || {}, { signal: controller.signal }))
      .catch(error => {
        if (controller.signal.aborted && !(signal && signal.aborted)) throw new Error('Délai de réponse dépassé. Vérifiez la connexion réseau et la disponibilité de Supabase.');
        throw error;
      })
      .finally(() => { clearTimeout(timer); if (signal && onAbort) signal.removeEventListener('abort', onAbort); });
  }
  function authMessage(error) {
    const message = String(error && error.message || '');
    if (/fetch|network|failed to|délai|timeout/i.test(message)) return 'Connexion au service impossible ou trop lente. Vérifiez Internet, l’heure du poste et les restrictions réseau de votre entreprise.';
    if (/invalid login credentials|invalid.*credentials/i.test(message)) return 'Nom d’utilisateur ou mot de passe incorrect.';
    if (/email not confirmed/i.test(message)) return 'Cette adresse e-mail n’est pas encore confirmée. Vérifiez votre boîte de réception.';
    if (/too many requests|rate limit/i.test(message)) return 'Trop de tentatives. Patientez quelques minutes avant de réessayer.';
    return message || 'La demande a échoué. Réessayez ou contactez l’administrateur.';
  }
  function renderLogin(resolve) {
    $('#nav').innerHTML = ''; $('#topActions').innerHTML = '';
    $('#view').innerHTML = '<div class="card" style="max-width:420px;margin:40px auto"><h2>Connexion</h2><p class="muted small">Accès réservé aux utilisateurs autorisés.</p>' +
      '<form id="loginForm"><label class="f"><span>Nom d’utilisateur</span><input type="text" id="lgUsername" autocomplete="username" maxlength="32" placeholder="H.elkilani" required style="width:100%"></label>' +
      '<label class="f"><span>Mot de passe</span><input type="password" id="lgPwd" autocomplete="current-password" required style="width:100%"></label>' +
      '<div id="lgMsg" class="small" role="status" style="color:var(--bad);min-height:18px;margin-bottom:8px"></div><button class="primary" type="submit" id="lgBtn">Se connecter</button> <button type="button" id="forgotLink">Mot de passe oublié ?</button></form></div>';
    $('#forgotLink').onclick = () => renderForgot(resolve);
    $('#loginForm').onsubmit = async ev => {
      ev.preventDefault(); const b = $('#lgBtn'), msg = $('#lgMsg'); b.disabled = true; msg.textContent = '';
      try {
        const { data, error } = await sb.functions.invoke('username-login', {
          body: { username: $('#lgUsername').value.trim(), password: $('#lgPwd').value }
        });
        if (error) {
          if (error.context && typeof error.context.json === 'function') {
            const detail = await error.context.json().catch(() => null);
            if (detail && typeof detail.error === 'string') throw new Error(detail.error);
          }
          throw error;
        }
        if (!data || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') {
          throw new Error('Le service de connexion n’a pas renvoyé de session valide.');
        }
        const result = await sb.auth.setSession({
          access_token: data.access_token, refresh_token: data.refresh_token
        });
        if (result.error) throw result.error;
        if (!result.data.session) throw new Error('Supabase n’a pas renvoyé de session.');
        freshLogin = true; resolve(result.data.session);
      } catch (error) { msg.textContent = authMessage(error); b.disabled = false; }
    };
  }
  function loginView() { return new Promise(resolve => renderLogin(resolve)); }
  function renderForgot(resolve) {
    $('#view').innerHTML = '<div class="card" style="max-width:420px;margin:40px auto"><h2>Réinitialiser le mot de passe</h2><p class="muted small">Un lien sera envoyé à l’adresse e-mail associée à votre compte.</p>' +
      '<form id="forgotForm"><label class="f"><span>Adresse e-mail</span><input type="email" id="forgotMail" autocomplete="email" required style="width:100%"></label>' +
      '<div id="forgotMsg" class="small" role="status" style="min-height:36px;margin-bottom:8px"></div><button class="primary" id="forgotBtn">Envoyer le lien</button> <button type="button" id="backLogin">Retour à la connexion</button></form></div>';
    $('#backLogin').onclick = () => renderLogin(resolve);
    $('#forgotForm').onsubmit = async ev => {
      ev.preventDefault(); const b = $('#forgotBtn'), msg = $('#forgotMsg'); b.disabled = true; msg.textContent = '';
      try {
        const redirect = new URL(location.pathname, location.origin);
        redirect.searchParams.set('recovery', '1');
        const { error } = await sb.auth.resetPasswordForEmail($('#forgotMail').value.trim(), { redirectTo: redirect.toString() });
        if (error) throw error;
        msg.className = 'small note info'; msg.textContent = 'Si cette adresse correspond à un compte, un lien de récupération va être envoyé. Vérifiez aussi vos courriers indésirables.';
      } catch (error) { msg.className = 'small note bad'; msg.textContent = authMessage(error); }
      finally { b.disabled = false; }
    };
  }
  function recoveryExpired(resolve) {
    const invite = isInviteUrl();
    $('#view').innerHTML = '<div class="card" style="max-width:520px;margin:40px auto"><h2>' + (invite ? 'Invitation expirée ou invalide' : 'Lien de récupération expiré ou invalide') + '</h2><p>' + (invite ? 'Demandez à l’administrateur de renvoyer l’invitation.' : 'Demandez un nouveau lien de réinitialisation depuis l’écran de connexion.') + ' Vérifiez que le navigateur a ouvert la même adresse du site.</p><button class="primary" id="retryRecovery">Retour à la connexion</button></div>';
    $('#retryRecovery').onclick = () => { history.replaceState(null, '', location.pathname); renderLogin(resolve); };
  }
  function recoveryView() {
    return new Promise(resolve => {
      const invite = isInviteUrl();
      $('#view').innerHTML = '<div class="card" style="max-width:420px;margin:40px auto"><h2>' + (invite ? 'Créer votre mot de passe' : 'Définir un nouveau mot de passe') + '</h2><form id="recoveryForm">' +
        '<label class="f"><span>Nouveau mot de passe</span><input type="password" id="newPwd" autocomplete="new-password" minlength="8" required style="width:100%"></label>' +
        '<label class="f"><span>Confirmer le mot de passe</span><input type="password" id="confirmPwd" autocomplete="new-password" minlength="8" required style="width:100%"></label>' +
        '<div id="recoveryMsg" class="small" role="status" style="min-height:24px;margin-bottom:8px"></div><button class="primary" id="recoveryBtn">' + (invite ? 'Créer le mot de passe' : 'Enregistrer le nouveau mot de passe') + '</button></form></div>';
      $('#recoveryForm').onsubmit = async ev => {
        ev.preventDefault(); const b = $('#recoveryBtn'), msg = $('#recoveryMsg');
        if ($('#newPwd').value !== $('#confirmPwd').value) { msg.textContent = 'Les deux mots de passe ne correspondent pas.'; return; }
        b.disabled = true; msg.textContent = '';
        try {
          const { error } = await sb.auth.updateUser({ password: $('#newPwd').value });
          if (error) throw error;
          freshLogin = true; resolve(true);
        } catch (error) { msg.textContent = /expired|invalid|otp/i.test(String(error.message)) ? 'Ce lien a expiré ou a déjà été utilisé. Demandez un nouveau lien.' : authMessage(error); b.disabled = false; }
      };
    });
  }
  function safeDatabaseMessage(what, error) {
    const code = error && error.code ? String(error.code) : '';
    if (code === '42501' || code === 'PGRST301') return what + ' : accès refusé par les règles de sécurité.';
    if (code === '23505') return what + ' : cette donnée existe déjà.';
    if (code === '23503') return what + ' : une donnée liée est introuvable.';
    if (code === '57014') return what + ' : l’opération a dépassé le délai autorisé.';
    if (code && /^PGRST/.test(code)) return what + ' : données non disponibles. Rechargez la page.';
    return what + ' : erreur serveur. Réessayez ou contactez l’administrateur.';
  }
  const need = (r, what) => { if (r.error) throw new Error(safeDatabaseMessage(what, r.error)); return r.data; };

  window.PILOTAGE_BACKEND = {
    who() { return profile ? (profile.email || '') + ' (' + (profile.role === 'admin' ? 'Admin' : 'User') + ')' : ''; },
    userId() { return session && session.user.id; },
    justSignedIn() { return freshLogin; },
    async signOut() {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      if (window.PILOTAGE_BACKEND_AUDIT_LOGGER) {
        try { await window.PILOTAGE_BACKEND_AUDIT_LOGGER('Déconnexion', 'Déconnexion volontaire', 'Réussi'); } catch (_) {}
      }
      const { error } = await sb.auth.signOut();
      if (error) throw error;
      location.reload();
    },
    async listUsers() {
      if (!profile || profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      return need(await sb.from('profiles').select('id,email,full_name,role').order('email'), 'Lecture des comptes');
    },
    async listLogisticsOwners() {
      if (!profile || profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      const owners = [], pageSize = 500;
      for (let from = 0; ; from += pageSize) {
        const batch = need(await sb.from('profiles').select('id,email,full_name').order('id')
          .range(from, from + pageSize - 1), 'Lecture des propriétaires logistiques');
        owners.push(...batch);
        if (batch.length < pageSize) break;
      }
      if (!owners.some(owner => owner.id === session.user.id)) throw new Error('Votre profil ne figure pas dans la liste des propriétaires.');
      return owners;
    },
    async inviteUser(email, fullName) {
      if (!profile || profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      const { data, error } = await sb.functions.invoke('admin-invite-user', {
        body: { email: String(email || '').trim(), full_name: String(fullName || '').trim() }
      });
      if (error) {
        let detail = error.message;
        if (error.context && typeof error.context.json === 'function') {
          const body = await error.context.json().catch(() => null);
          if (body && body.error) detail = String(body.error).slice(0, 300);
        }
        if (/secret|service.role|database|postgres|password|apikey|authorization/i.test(detail)) {
          throw new Error('Invitation impossible. Vérifiez la configuration Supabase ou contactez l’administrateur.');
        }
        throw new Error(detail && detail.length < 300 ? detail : 'Invitation impossible.');
      }
      if (!data || !data.id) throw new Error('Supabase n’a pas confirmé la création du compte.');
      return data;
    },
    async setUserRole(id, role) {
      if (!profile || profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      if (!['admin', 'user'].includes(role)) throw new Error('Rôle invalide.');
      if (id === session.user.id) throw new Error('Vous ne pouvez pas modifier votre propre rôle ici.');
      need(await sb.from('profiles').update({ role }).eq('id', id).select('id').single(), 'Modification du rôle');
    },
    async adminDashboard() {
      if (!profile || profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      const users = need(await sb.from('profiles').select('id,email,full_name,role,created_at').order('created_at', { ascending: false }), 'Lecture des comptes');
      const extractions = need(await sb.from('extractions').select('id,owner_id,extraction_date,status,total_rows').order('extraction_date', { ascending: false }), 'Lecture des extractions');
      const imports = need(await sb.from('logistics_imports').select('id,owner_id,created_at').order('created_at', { ascending: false }), 'Lecture des imports REC/EXP');
      const audit = need(await sb.from('audit_log').select('ts,user_email,op,result').order('ts', { ascending: false }).limit(100), 'Lecture du journal');
      const now = Date.now();
      const activeWindow = now - 30 * 24 * 60 * 60 * 1000;
      const signins = audit.filter(row => row.op === 'Connexion');
      return {
        users,
        extractions,
        imports,
        audit,
        activeUsers30d: new Set(signins.filter(row => new Date(row.ts).getTime() >= activeWindow).map(row => row.user_email).filter(Boolean)).size,
        databaseConnected: true
      };
    },
    createLogisticsStore(ownerId, options) {
      if (!profile || !session) throw new Error('Connexion requise.');
      const targetOwnerId = ownerId || session.user.id;
      if (targetOwnerId !== session.user.id && profile.role !== 'admin') throw new Error('Accès réservé à l’administrateur.');
      if (!window.LogisticsSupabaseStore) throw new Error('Le module logistique Supabase est indisponible.');
      return window.LogisticsSupabaseStore.create(sb, targetOwnerId,
        Object.assign({}, options || {}, { readOnly: targetOwnerId !== session.user.id || !!(options && options.readOnly) }));
    },
    async listKpiSources() {
      if (!sb || !session) throw new Error('Connexion Supabase requise.');
      const extractions = need(await sb.from('extractions')
        .select('id,extraction_date,file_name,total_rows,total_palets,occupied_locations,occupancy_rate,metadata,status')
        .order('extraction_date', { ascending: false }).limit(100), 'Lecture des sources KPI stock');
      const configRow = need(await sb.from('settings').select('value').eq('key', 'config').maybeSingle(),
        'Lecture de la configuration KPI');
      const latestStockRows = [];
      if (extractions && extractions[0] && extractions[0].id) {
        for (let from = 0; ; from += CHUNK_ROWS) {
          const batch = need(await sb.from('stock_details').select('raw_data,emplacement,produit,description,type_produit,status,quantite,unite,reception,date_limite,lot,type_blocage,contenant,date_reception')
            .eq('extraction_id', extractions[0].id).order('id').range(from, from + CHUNK_ROWS - 1),
            'Lecture détaillée KPI stock');
          latestStockRows.push(...batch);
          if (batch.length < CHUNK_ROWS) break;
        }
      }
      return { extractions: extractions || [], config: configRow ? configRow.value : null, latestStockRows };
    },
    async init(Store, Audit, E) {
      if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) fail('Configuration manquante : renseignez SUPABASE_URL et SUPABASE_ANON_KEY dans config.js.');
      if (!window.supabase || !window.supabase.createClient) fail('Bibliothèque Supabase introuvable (vendor/supabase.js). Rechargez la page ou vérifiez le dépôt publié.');
      sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true },
        global: { fetch: timeoutFetch }
      });
      const result = await sb.auth.getSession();
      if (result.error && !isRecoveryUrl()) throw new Error('Lecture de la session impossible : ' + authMessage(result.error));
      session = result.data ? result.data.session : null;
      if (isRecoveryUrl()) {
        if (!session) session = await new Promise(resolve => recoveryExpired(resolve));
        else await recoveryView();
        history.replaceState(null, '', location.pathname + '#import');
      }
      while (!session) session = await loginView();
      const pr = await sb.from('profiles').select('id,email,full_name,role').eq('id', session.user.id).maybeSingle();
      if (pr.error) throw new Error(safeDatabaseMessage('Impossible de vérifier votre profil Supabase', pr.error));
      if (!pr.data) throw new Error('Aucun profil n’est associé à ce compte. L’administrateur doit vérifier la ligne profiles et la migration Supabase.');
      if (!['admin', 'user'].includes(pr.data.role)) throw new Error('Rôle de compte inconnu (' + pr.data.role + '). L’administrateur doit vérifier les rôles Supabase.');
      profile = pr.data; profile.email = profile.email || session.user.email;
      function resetInactivityTimer() {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(async () => {
          try {
            await sb.auth.signOut();
          } finally {
            location.reload();
          }
        }, INACTIVITY_MS);
      }
      ['pointerdown', 'keydown', 'mousemove', 'touchstart'].forEach(eventName => {
        window.addEventListener(eventName, resetInactivityTimer, { passive: true });
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) resetInactivityTimer();
      });
      resetInactivityTimer();

      window.LogiStore = {
        canImport: true,
        canWrite: profile.role === 'admin',
        async audit(op, detail, result) { return Audit.log(op, detail, result); },
        async list() {
          const records = need(await sb.from('logistics_imports').select('import_key,owner_id,payload,created_at').order('created_at', { ascending: false }), 'Lecture des imports REC/EXP');
          const owners = {};
          if (profile.role === 'admin' && records.length) {
            const users = need(await sb.from('profiles').select('id,email,full_name'), 'Lecture des auteurs des imports REC/EXP');
            users.forEach(user => { owners[user.id] = user.full_name || user.email || 'Utilisateur'; });
          }
          const rows = records.map(row => Object.assign({}, row.payload, {
            key: row.import_key, ownerId: row.owner_id,
            author: row.owner_id === session.user.id ? (profile.full_name || profile.email) : (owners[row.owner_id] || 'Utilisateur inconnu')
          }));
          if (profile.role === 'admin') {
            const legacy = need(await sb.from('settings').select('key,value').like('key', 'logi_import_%').order('updated_at', { ascending: false }), 'Lecture des anciens imports REC/EXP')
              .map(row => Object.assign({}, row.value, { key: row.key.slice('logi_import_'.length), author: 'Ancien import · auteur non identifié' }));
            return rows.concat(legacy);
          }
          return rows;
        },
        async save(key, value) {
          need(await sb.from('logistics_imports').upsert({ owner_id: session.user.id, import_key: key, payload: value, created_at: value.at || new Date().toISOString() }, { onConflict: 'owner_id,import_key' }), 'Enregistrement de l’import REC/EXP');
        }
      };
      Store.mode = 'shared'; Store.canWrite = profile.role === 'admin'; Store.canImport = true; Store.isAdmin = profile.role === 'admin'; Audit.uid = session.user.id;
      Store.list = async () => {
        const rows = need(await sb.from('extractions').select('id,owner_id,extraction_date,file_name,total_rows,total_palets,occupied_locations,occupancy_rate,metadata').order('extraction_date', { ascending: true }), 'Lecture de l’historique');
        const names = {};
        if (profile.role === 'admin' && rows.length) {
          const users = need(await sb.from('profiles').select('id,email,full_name'), 'Lecture des auteurs de l’historique');
          users.forEach(user => { names[user.id] = user.full_name || user.email || 'Utilisateur'; });
        }
        return rows.map(r => {
          const m = r.metadata || {};
          return { id: r.id, ownerId: r.owner_id, ownerName: r.owner_id ? (names[r.owner_id] || (r.owner_id === session.user.id ? profile.full_name || profile.email : 'Utilisateur inconnu')) : 'Non attribuée', created: new Date(r.extraction_date || Date.now()).getTime(), summary: m.summary || {
            date: (r.extraction_date || '').slice(0, 10), fileName: r.file_name || '', lignes: r.total_rows || 0,
            palettes: r.total_palets || 0, occupationAjustee: r.occupied_locations || 0,
            tauxOfficiel: Number(r.occupancy_rate || 0)
          }, mapping: m.mapping || {}, config: m.config || null, refDate: m.refDate || null, first: m.first || 0 };
        });
      };
      Store.loadRows = async id => {
        let out = [], from = 0;
        while (true) {
          const batch = need(await sb.from('stock_details').select('raw_data').eq('extraction_id', id).order('id').range(from, from + CHUNK_ROWS - 1), 'Lecture des lignes');
          out = out.concat(batch.map(x => x.raw_data).filter(Boolean));
          if (batch.length < CHUNK_ROWS) break;
          from += CHUNK_ROWS;
        }
        return out;
      };
      Store.put = async (entry, rows) => {
        const summary = entry.summary || {};
        const payload = {
          owner_id: entry.ownerId || session.user.id,
          file_name: summary.fileName || 'Import Excel',
          extraction_date: new Date(entry.created || Date.now()).toISOString(),
          total_rows: Number(summary.lignesExcel ?? summary.lignes ?? rows.length) || rows.length,
          total_palets: Number(summary.palettes || 0),
          occupied_locations: Number(summary.occupationAjustee || 0),
          occupancy_rate: Number(summary.tauxOfficiel || 0),
          status: 'processing',
          metadata: { summary, mapping: entry.mapping || {}, config: entry.config || null, refDate: entry.refDate || null, first: entry.first || 0 }
        };
        let saved;
        if (entry.id && !String(entry.id).startsWith('x')) {
          saved = need(await sb.from('extractions').update(payload).eq('id', entry.id).select('id').single(), 'Mise à jour extraction');
        } else {
          saved = need(await sb.from('extractions').insert(payload).select('id').single(), 'Création extraction');
        }
        entry.id = saved.id;
        need(await sb.from('stock_details').delete().eq('extraction_id', entry.id), 'Nettoyage des anciennes lignes');
        const map = entry.mapping || {};
        const val = (r, k) => { const i = map[k]; return i == null ? null : (r.cells && r.cells[i] !== undefined ? r.cells[i] : null); };
        const details = rows.map(r => ({
          extraction_id: entry.id,
          emplacement: r.emplacement ?? val(r, 'emplacement'), produit: r.produit ?? val(r, 'produit'),
          description: r.description ?? val(r, 'description'), type_produit: r.typeProduit ?? val(r, 'typeProduit'),
          status: r.status ?? val(r, 'status'), quantite: r.quantite ?? val(r, 'quantite'),
          unite: r.unite ?? val(r, 'unite'), reception: r.reception ?? val(r, 'reception'),
          date_limite: r.dlc ?? r.date_limite ?? null, lot: r.lot ?? val(r, 'lot'),
          type_blocage: r.typeBlocage ?? val(r, 'typeBlocage'), contenant: r.contenant ?? val(r, 'contenant'),
          date_reception: r.dateReception ?? val(r, 'dateReception'), product_id: r.product_id ?? null, raw_data: r
        }));
        for (let i = 0; i < details.length; i += CHUNK_ROWS) {
          need(await sb.from('stock_details').insert(details.slice(i, i + CHUNK_ROWS)), 'Enregistrement des détails (' + (i + 1) + ')');
        }
        need(await sb.from('extractions').update({ status: 'completed' }).eq('id', entry.id), 'Finalisation extraction');
      };
      Store.putMeta = async entry => {
        const s = entry.summary || {};
        need(await sb.from('extractions').update({ file_name: s.fileName || '', total_rows: Number(s.lignesExcel ?? s.lignes ?? 0), total_palets: Number(s.palettes || 0), occupied_locations: Number(s.occupationAjustee || 0), occupancy_rate: Number(s.tauxOfficiel || 0), metadata: { summary: s, mapping: entry.mapping || {}, config: entry.config || null, refDate: entry.refDate || null, first: entry.first || 0 } }).eq('id', entry.id), 'Mise à jour extraction');
      };
      Store.del = async id => { need(await sb.from('extractions').delete().eq('id', id), 'Suppression'); };
      Store.loadConfig = async () => {
        const r = await sb.from('settings').select('value').eq('key', 'config').maybeSingle();
        if (r.error) throw new Error('Lecture des paramètres : ' + r.error.message);
        return r.data ? E.mergeConfig(r.data.value) : E.defaultConfig();
      };
      Store.saveConfig = async c => { need(await sb.from('settings').upsert({ key: 'config', value: c, updated_at: new Date().toISOString() }), 'Enregistrement des paramètres'); };
      Audit.log = async (op, detail, result) => {
        try {
          const r = await sb.from('audit_log').insert({ user_id: session.user.id, op, detail: String(detail || '').slice(0, 600), result: String(result || 'Réussi').slice(0, 300), user_email: profile.email });
          if (r.error) { console.warn('Écriture du journal d’audit impossible :', r.error.message); return false; }
          return true;
        } catch (error) { console.warn('Écriture du journal d’audit impossible :', error); return false; }
      };
      Audit.list = async () => need(await sb.from('audit_log').select('ts, user_email, op, detail, result').order('ts', { ascending: false }).limit(5000), 'Lecture du journal').map(r => ({ ts: r.ts, user: r.user_email || 'inconnu', op: r.op, detail: r.detail, result: r.result }));
      window.PILOTAGE_BACKEND_AUDIT_LOGGER = (op, detail, result) => Audit.log(op, detail, result);
      if (freshLogin) {
        await Audit.log('Connexion', 'Connexion Supabase réussie', 'Réussi');
      }
      sb.auth.onAuthStateChange((ev, nextSession) => {
        if (ev === 'SIGNED_OUT') location.reload();
        if (ev === 'TOKEN_REFRESHED' && nextSession) session = nextSession;
      });
    }
  };
})();
