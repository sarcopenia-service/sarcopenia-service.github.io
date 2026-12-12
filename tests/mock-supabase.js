// In-memory stand-in for supabase-js, covering only the calls js/app.js makes.
// Lets tests/ui.html exercise every screen without a real Supabase project.
(function () {
  'use strict';

  // Sign in with password 'demo' as admin@example.test (approved admin),
  // staff@example.test (approved staff) or wait@example.test (pending), or create a new account.
  var users = [
    { id: 'user-admin', email: 'admin@example.test', password: 'demo' },
    { id: 'user-staff', email: 'staff@example.test', password: 'demo' },
    { id: 'user-wait', email: 'wait@example.test', password: 'demo' }
  ];
  var db = {
    patients: [],
    assessments: [],
    physicians: [
      { id: 'doc-1', name: 'นพ.ประวิทย์ จำรูญธเนศกุล', active: true, created_at: '2026-12-01T00:00:00Z' },
      { id: 'doc-2', name: 'พญ.ศิดิภา โชติชัยสถิตย์', active: true, created_at: '2026-12-01T00:00:00Z' },
      { id: 'doc-3', name: 'นพ.พิพัฒน์ ชุมเกษียร', active: false, created_at: '2026-12-01T00:00:00Z' }
    ],
    staff: [
      { user_id: 'user-admin', email: 'admin@example.test', display_name: 'Admin One', status: 'approved', role: 'admin', created_at: '2026-12-01T08:00:00Z' },
      { user_id: 'user-staff', email: 'staff@example.test', display_name: 'Somchai PT', status: 'approved', role: 'staff', created_at: '2026-12-02T08:00:00Z' },
      { user_id: 'user-wait', email: 'wait@example.test', display_name: 'Waiting Nurse', status: 'pending', role: 'staff', created_at: '2026-12-03T08:00:00Z' },
      { user_id: 'user-wait2', email: 'wait2@example.test', display_name: 'Second Waiter', status: 'pending', role: 'staff', created_at: '2026-12-04T08:00:00Z' }
    ]
  };
  var user = null;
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
      var row = Object.assign({ id: uuid(), created_at: new Date(Date.now() + seq).toISOString() },
        this.table === 'physicians' ? { active: true } : {}, clone(this.payload));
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
        rpc: function (name, args) {
          var self = db.staff.filter(function (s) { return user && s.user_id === user.id; })[0];
          var admin = self && self.status === 'approved' && self.role === 'admin';
          var err = function (m) { return Promise.resolve({ data: null, error: { message: m } }); };
          if (name.indexOf('admin_') === 0 && !admin) return err('admin only');
          if (name === 'admin_set_status') {
            if (args.targets.indexOf(user.id) !== -1) return err('cannot change your own account');
            db.staff.forEach(function (s) { if (args.targets.indexOf(s.user_id) !== -1) s.status = args.new_status; });
          } else if (name === 'admin_set_role') {
            if (args.target === user.id) return err('cannot change your own account');
            db.staff.forEach(function (s) { if (s.user_id === args.target) s.role = args.new_role; });
          } else if (name === 'admin_set_name') {
            db.staff.forEach(function (s) { if (s.user_id === args.target) s.display_name = args.new_name; });
          } else if (name === 'admin_reset_password') {
            if (args.new_password.length < 8) return err('password must be at least 8 characters');
            users.forEach(function (u) { if (u.id === args.target) u.password = args.new_password; });
          }
          return Promise.resolve({ data: null, error: null });
        },
        auth: {
          onAuthStateChange: function (fn) {
            listeners.push(fn);
            setTimeout(function () { fn('INITIAL_SESSION', currentSession); }, 0);
          },
          signInWithPassword: function (c) {
            var u = users.filter(function (x) { return x.email === c.email && x.password === c.password; })[0];
            if (!u) return Promise.resolve({ error: { message: 'Invalid login credentials' } });
            user = { id: u.id, email: u.email };
            currentSession = { user: user };
            setTimeout(function () { emit('SIGNED_IN'); }, 0);
            return Promise.resolve({ data: { session: currentSession }, error: null });
          },
          signUp: function (c) {
            if (users.some(function (x) { return x.email === c.email; })) {
              return Promise.resolve({ data: {}, error: { message: 'User already registered' } });
            }
            var u = { id: uuid(), email: c.email, password: c.password };
            users.push(u);
            db.staff.push({ user_id: u.id, email: u.email, display_name: c.options.data.display_name || null,
              status: 'pending', role: 'staff', created_at: new Date().toISOString() });
            user = { id: u.id, email: u.email };
            currentSession = { user: user };
            setTimeout(function () { emit('SIGNED_IN'); }, 0);
            return Promise.resolve({ data: { session: currentSession, user: user }, error: null });
          },
          updateUser: function (c) {
            users.forEach(function (u) { if (user && u.id === user.id) u.password = c.password; });
            return Promise.resolve({ data: { user: user }, error: null });
          },
          signOut: function () { user = null; currentSession = null; emit('SIGNED_OUT'); return Promise.resolve({ error: null }); }
        }
      };
    }
  };
  window.__mockDb = db;
})();
