// In-memory stand-in for supabase-js, covering only the calls js/app.js makes.
// Lets tests/ui.html exercise every screen without a real Supabase project.
(function () {
  'use strict';

  var db = { patients: [], assessments: [] };
  var user = { id: 'user-1', email: 'demo@example.test' };
  var listeners = [];
  var currentSession = null;
  var seq = 0;

  function uuid() { seq++; return '00000000-0000-4000-8000-' + String(seq).padStart(12, '0'); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function Query(table) {
    this.table = table; this.filters = []; this.orders = []; this.op = 'select';
    this.payload = null; this.cols = '*'; this.lim = null; this.mode = 'many';
  }
  Query.prototype.select = function (cols) { if (this.op === 'select') this.cols = cols || '*'; return this; };
  Query.prototype.insert = function (p) { this.op = 'insert'; this.payload = p; return this; };
  Query.prototype.update = function (p) { this.op = 'update'; this.payload = p; return this; };
  Query.prototype.delete = function () { this.op = 'delete'; return this; };
  Query.prototype.eq = function (k, v) { this.filters.push(function (r) { return r[k] === v; }); return this; };
  Query.prototype.not = function (k) { this.filters.push(function (r) { return r[k] !== null && r[k] !== undefined; }); return this; };
  Query.prototype.order = function (k, o) { this.orders.push({ k: k, asc: !o || o.ascending !== false }); return this; };
  Query.prototype.limit = function (n) { this.lim = n; return this; };
  Query.prototype.single = function () { this.mode = 'single'; return this; };
  Query.prototype.maybeSingle = function () { this.mode = 'maybe'; return this; };

  Query.prototype.run = function () {
    var rows = db[this.table], self = this;
    var match = function (r) { return self.filters.every(function (f) { return f(r); }); };
    var out;
    if (this.op === 'insert') {
      if (this.table === 'patients' && rows.some(function (r) { return r.code === self.payload.code; })) {
        return { data: null, error: { code: '23505', message: 'duplicate key value' } };
      }
      var row = Object.assign({ id: uuid(), created_at: new Date(Date.now() + seq).toISOString() }, clone(this.payload));
      rows.push(row);
      out = [row];
    } else if (this.op === 'update') {
      out = rows.filter(match);
      out.forEach(function (r) { Object.assign(r, clone(self.payload)); });
    } else if (this.op === 'delete') {
      var gone = rows.filter(match).map(function (r) { return r.id; });
      db[this.table] = rows.filter(function (r) { return !match(r); });
      if (this.table === 'patients') {
        db.assessments = db.assessments.filter(function (a) { return gone.indexOf(a.patient_id) === -1; });
      }
      return { data: null, error: null };
    } else {
      out = rows.filter(match);
    }
    out = clone(out);
    this.orders.forEach(function (o) {
      out.sort(function (a, b) { return (a[o.k] < b[o.k] ? -1 : a[o.k] > b[o.k] ? 1 : 0) * (o.asc ? 1 : -1); });
    });
    if (this.lim !== null) out = out.slice(0, this.lim);
    // Embedded relations used by the app.
    if (this.table === 'patients' && this.cols.indexOf('assessments(') !== -1) {
      out.forEach(function (p) { p.assessments = clone(db.assessments.filter(function (a) { return a.patient_id === p.id; })); });
    }
    if (this.table === 'assessments' && this.cols.indexOf('patient:patients') !== -1) {
      out.forEach(function (a) { a.patient = clone(db.patients.filter(function (p) { return p.id === a.patient_id; })[0] || null); });
    }
    if (this.mode === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'expected one row' } };
    if (this.mode === 'maybe') return { data: out[0] || null, error: null };
    return { data: out, error: null };
  };
  Query.prototype.then = function (ok, fail) {
    var self = this;
    return new Promise(function (resolve) { setTimeout(function () { resolve(self.run()); }, 10); }).then(ok, fail);
  };

  function emit(event) { listeners.forEach(function (fn) { fn(event, currentSession); }); }

  window.supabase = {
    createClient: function () {
      return {
        from: function (table) { return new Query(table); },
        rpc: function (name) { return Promise.resolve({ data: name === 'is_staff', error: null }); },
        auth: {
          onAuthStateChange: function (fn) {
            listeners.push(fn);
            setTimeout(function () { fn('INITIAL_SESSION', currentSession); }, 0);
          },
          signInWithPassword: function (c) {
            if (c.password !== 'demo') return Promise.resolve({ error: { message: 'Invalid login credentials' } });
            currentSession = { user: user };
            setTimeout(function () { emit('SIGNED_IN'); }, 0);
            return Promise.resolve({ data: { session: currentSession }, error: null });
          },
          signOut: function () { currentSession = null; emit('SIGNED_OUT'); return Promise.resolve({ error: null }); }
        }
      };
    }
  };
  window.__mockDb = db;
})();
