/* Connexion à Supabase (base PostgreSQL + authentification) pour Dashboard Analytics Stock.
   Seules l'URL du projet et la clé « anon » (publique par conception) figurent dans config.js.
   La protection des données repose sur la sécurité par ligne (RLS) définie dans supabase/schema.sql.
   Aucune clé « service_role » ni mot de passe ne doit jamais apparaître dans ce dossier. */
(function () {
  'use strict';
  const cfg = window.PILOTAGE_CONFIG || {};
  let sb = null, session = null, profile = null;
  const $ = s => document.querySelector(s);
  const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CHUNK_ROWS = 500;
  const jsonOr = (v, fallback) => v == null ? fallback : v;

  function fail(msg) { $('#view').innerHTML = '<div class="card"><h2>Connexion impossible</h2><p>' + esc(msg) + '</p></div>'; return new Promise(() => {}); }
  function loginView() {
    return new Promise(resolve => {
      $('#nav').innerHTML = ''; $('#topActions').innerHTML = '';
      $('#view').innerHTML = '<div class="card" style="max-width:420px;margin:40px auto"><h2>Connexion</h2><p class="muted small">Accès réservé aux utilisateurs autorisés.</p>' +
        '<form id="loginForm"><label class="f"><span>Adresse e-mail</span><input type="email" id="lgMail" autocomplete="username" required style="width:100%"></label>' +
        '<label class="f"><span>Mot de passe</span><input type="password" id="lgPwd" autocomplete="current-password" required style="width:100%"></label>' +
        '<div id="lgMsg" class="small" style="color:var(--bad);min-height:18px;margin-bottom:8px"></div><button class="primary" type="submit" id="lgBtn">Se connecter</button></form></div>';
      $('#loginForm').onsubmit = async ev => {
        ev.preventDefault(); const b = $('#lgBtn'); b.disabled = true; $('#lgMsg').textContent = '';
        const { data, error } = await sb.auth.signInWithPassword({ email: $('#lgMail').value.trim(), password: $('#lgPwd').value });
        if (error || !data.session) { $('#lgMsg').textContent = 'Identifiants incorrects ou compte non autorisé.'; b.disabled = false; return; }
        resolve(data.session);
      };
    });
  }
  const need = (r, what) => { if (r.error) throw new Error(what + ' : ' + r.error.message); return r.data; };

  window.PILOTAGE_BACKEND = {
    who() { return profile ? (profile.email || '') + ' (' + (profile.role === 'admin' ? 'administrateur' : 'consultation') + ')' : ''; },
    async signOut() { try { await sb.auth.signOut(); } finally { location.reload(); } },
    async init(Store, Audit, E) {
      if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return fail('Configuration manquante : renseignez SUPABASE_URL et SUPABASE_ANON_KEY dans config.js (voir le guide de déploiement).');
      if (!window.supabase || !window.supabase.createClient) return fail('Bibliothèque Supabase introuvable (vendor/supabase.js).');
      sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
      session = (await sb.auth.getSession()).data.session;
      while (!session) session = await loginView();
      const pr = await sb.from('profiles').select('email, full_name, role').eq('id', session.user.id).maybeSingle();
      if (pr.error || !pr.data) { await sb.auth.signOut(); return fail('Ce compte n\'a pas de profil autorisé. Contactez l\'administrateur.'); }
      profile = pr.data; profile.email = profile.email || session.user.email;
      window.LogiStore = {
        canWrite: profile.role === 'admin',
        async list() {
          const r = await sb.from('settings').select('key,value').like('key','logi_import_%').order('updated_at',{ascending:false});
          if(r.error) throw r.error; return r.data.map(x=>x.value);
        },
        async save(key,value) {
          const r = await sb.from('settings').upsert({key:'logi_import_'+key,value,updated_at:new Date().toISOString()});
          if(r.error) throw r.error;
        }
      };
      Store.mode = 'shared'; Store.canWrite = profile.role === 'admin'; Audit.uid = session.user.id;
      // Schéma compatible avec les tables existantes extractions / stock_details.
      // La colonne metadata conserve les paramètres nécessaires à la reconstruction de l'analyse.
      Store.list = async () => need(await sb.from('extractions').select('*').order('extraction_date', { ascending: true }), 'Lecture de l’historique').map(r => {
        const m = r.metadata || {};
        return { id: r.id, created: new Date(r.extraction_date || Date.now()).getTime(), summary: m.summary || {
          date: (r.extraction_date || '').slice(0,10), fileName: r.file_name || '', lignes: r.total_rows || 0,
          palettes: r.total_palets || 0, occupationAjustee: r.occupied_locations || 0,
          tauxOfficiel: Number(r.occupancy_rate || 0)
        }, mapping: m.mapping || {}, config: m.config || null, refDate: m.refDate || null, first: m.first || 0 };
      });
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
        // Remove old rows only when replacing an existing extraction.
        need(await sb.from('stock_details').delete().eq('extraction_id', entry.id), 'Nettoyage des anciennes lignes');
        const map = entry.mapping || {};
        const val = (r, k) => { const i = map[k]; return i == null ? null : (r.cells && r.cells[i] !== undefined ? r.cells[i] : null); };
        const details = rows.map(r => ({
          extraction_id: entry.id,
          emplacement: r.emplacement ?? val(r,'emplacement'), produit: r.produit ?? val(r,'produit'),
          description: r.description ?? val(r,'description'), type_produit: r.typeProduit ?? val(r,'typeProduit'),
          status: r.status ?? val(r,'status'), quantite: r.quantite ?? val(r,'quantite'),
          unite: r.unite ?? val(r,'unite'), reception: r.reception ?? val(r,'reception'),
          date_limite: r.dlc ?? r.date_limite ?? null, lot: r.lot ?? val(r,'lot'),
          type_blocage: r.typeBlocage ?? val(r,'typeBlocage'), contenant: r.contenant ?? val(r,'contenant'),
          date_reception: r.dateReception ?? val(r,'dateReception'), product_id: r.product_id ?? null,
          raw_data: r
        }));
        for (let i = 0; i < details.length; i += CHUNK_ROWS) {
          need(await sb.from('stock_details').insert(details.slice(i, i + CHUNK_ROWS)), 'Enregistrement des détails (' + (i + 1) + ')');
        }
        need(await sb.from('extractions').update({ status: 'completed' }).eq('id', entry.id), 'Finalisation extraction');
      };
      Store.putMeta = async entry => {
        const s = entry.summary || {};
        need(await sb.from('extractions').update({ file_name: s.fileName || '', total_rows: Number(s.lignesExcel ?? s.lignes ?? 0), total_palets: Number(s.palettes || 0), occupied_locations: Number(s.occupationAjustee || 0), occupancy_rate: Number(s.tauxOfficiel || 0), metadata: { summary:s, mapping:entry.mapping || {}, config:entry.config || null, refDate:entry.refDate || null, first:entry.first || 0 } }).eq('id', entry.id), 'Mise à jour extraction');
      };
      Store.del = async id => { need(await sb.from('extractions').delete().eq('id', id), 'Suppression'); };
      Store.loadConfig = async () => { try { const r = await sb.from('settings').select('value').eq('key', 'config').maybeSingle(); return r.data ? E.mergeConfig(r.data.value) : E.defaultConfig(); } catch (e) { return E.defaultConfig(); } };
      Store.saveConfig = async c => { need(await sb.from('settings').upsert({ key: 'config', value: c, updated_at: new Date().toISOString() }), 'Enregistrement des paramètres'); };
      Audit.log = async (op, detail, result) => {
        try { const r = await sb.from('audit_log').insert({ op, detail: String(detail || '').slice(0, 600), result: String(result || 'Réussi').slice(0, 300), user_email: profile.email }); return !r.error; } catch (e) { return false; }
      };
      Audit.list = async () => need(await sb.from('audit_log').select('ts, user_email, op, detail, result').order('ts', { ascending: false }).limit(5000), 'Lecture du journal').map(r => ({ ts: r.ts, user: r.user_email || 'inconnu', op: r.op, detail: r.detail, result: r.result }));
      sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') location.reload(); });
    }
  };
})();
