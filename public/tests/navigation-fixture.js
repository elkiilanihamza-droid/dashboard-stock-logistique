(function () {
  'use strict';
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    if (link) {
      event.preventDefault();
      location.hash = link.getAttribute('href');
    }
  }, true);
  window.__navigationFixture = {
    clients: [{ id: 'lg', name: 'LG' }],
    products: [
      { id: 'a', clientId: 'lg', code: '001', description: 'Présent', unit: 'CTN' },
      { id: 'b', clientId: 'lg', code: '002', description: 'Absent', unit: 'CTN' }
    ],
    operations: [], stockRows: [], movements: [], imports: [],
    stockSnapshots: [], stockResults: [], settings: { stockThreshold: 60, rotation: {} }
  };
  const extractions = [];
  const extractionRows = new Map();
  window.PILOTAGE_BACKEND = {
    userId: () => 'synthetic-user',
    who: () => 'Test',
    justSignedIn: () => false,
    adminDashboard: async () => ({
      users: [{ id: '12345678-1234-4234-8234-123456789abc', role: 'user' }],
      extractions: [], imports: [], audit: [], activeUsers30d: 0, databaseConnected: true
    }),
    listUsers: async () => [{ id: '12345678-1234-4234-8234-123456789abc', role: 'user' }],
    listLogisticsOwners: async () => [{ id: 'synthetic-user', email: 'admin@example.test' }],
    async init(store, audit) {
      store.mode = 'shared';
      store.isAdmin = window.parent.__navigationInitialAdmin === true;
      store.canWrite = store.isAdmin;
      store.canImport = true;
      store.loadConfig = async () => window.StockEngine.defaultConfig();
      store.list = async () => structuredClone(extractions);
      store.put = async (entry, rows) => {
        extractions.push(structuredClone(entry));
        extractionRows.set(entry.id, structuredClone(rows));
      };
      store.loadRows = async id => structuredClone(extractionRows.get(id) || []);
      audit.log = async () => true;
      audit.list = async () => [];
      window.__setNavigationRole = isAdmin => {
        store.isAdmin = isAdmin;
        store.canWrite = isAdmin;
      };
      window.__setNavigationMode = mode => { store.mode = mode; };
      window.LogiStore = { canImport: true, list: async () => [], audit: async () => {}, save: async () => {} };
    },
    createLogisticsStore() {
      return {
        load: async () => structuredClone(window.__navigationFixture),
        save: async state => { window.__navigationFixture = structuredClone(state); }
      };
    }
  };
})();
