'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('login submits the username to the Edge Function and stores its session', async () => {
  const source = fs.readFileSync(require.resolve('../public/js/supabase-backend.js'), 'utf8');
  const elements = {};
  ['nav', 'topActions', 'view', 'forgotLink', 'loginForm', 'lgBtn', 'lgMsg', 'lgUsername', 'lgPwd']
    .forEach(id => { elements[`#${id}`] = { innerHTML: '', value: '', textContent: '' }; });
  elements['#lgUsername'].value = 'H.elkilani';
  elements['#lgPwd'].value = 'test-password';

  const calls = [];
  const session = { user: { id: 'user-id' } };
  const client = {
    auth: {
      async getSession() { return { data: { session: null } }; },
      async setSession(tokens) { calls.push(['setSession', tokens]); return { data: { session }, error: null }; }
    },
    functions: {
      async invoke(name, options) { calls.push(['invoke', name, options]); return {
        data: { access_token: 'access-token', refresh_token: 'refresh-token' }, error: null
      }; }
    },
    from() {
      return { select() { return { eq() { return { async maybeSingle() { return { data: null, error: null }; } }; } }; } };
    }
  };
  const window = {
    PILOTAGE_CONFIG: { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'public-key' },
    supabase: { createClient() { return client; } }
  };
  const context = {
    window, document: { querySelector(selector) { return elements[selector] || (elements[selector] = {}); } },
    location: { href: 'https://dashboard.example/', pathname: '/', origin: 'https://dashboard.example', hash: '' },
    URL, AbortController, setTimeout, clearTimeout, console,
    history: { replaceState() {} }
  };
  vm.runInNewContext(source, context);

  const init = window.PILOTAGE_BACKEND.init({}, {}, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(elements['#view'].innerHTML, /Nom d’utilisateur/);
  assert.match(elements['#view'].innerHTML, /placeholder="H\.elkilani"/);
  await elements['#loginForm'].onsubmit({ preventDefault() {} });
  await assert.rejects(init, /Aucun profil/);

  assert.equal(calls[0][0], 'invoke');
  assert.equal(calls[0][1], 'username-login');
  assert.equal(calls[0][2].body.username, 'H.elkilani');
  assert.equal(calls[0][2].body.password, 'test-password');
  assert.equal(calls[1][0], 'setSession');
  assert.equal(calls[1][1].access_token, 'access-token');
  assert.equal(calls[1][1].refresh_token, 'refresh-token');
});
