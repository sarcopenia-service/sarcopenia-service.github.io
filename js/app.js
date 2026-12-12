// Sarcopenia Service: single-page app. Routes (location.hash):
//   #/patients                 patient list
//   #/patients/new             new patient form
//   #/patient/<id>             patient summary, history and trends
//   #/patient/<id>/edit        edit patient
//   #/patient/<id>/assess      new assessment
//   #/assessment/<id>          assessment report
//   #/account                  change own password
//   #/admin                    data summary (admins only)
//   #/admin/staff              approve and manage staff (admins only)
//   #/admin/physicians         PM&R physician list (admins only)
(function () {
  'use strict';

  var t = I18N.t;
  var cfg = window.SARCOPENIA_CONFIG || {};
  var main = document.getElementById('main');
  var langBtn = document.getElementById('lang-btn');
  var signoutBtn = document.getElementById('signout-btn');
  var userEmail = document.getElementById('user-email');
  var nav = document.getElementById('nav');

  var sb = null;
  var session = null;
  var me = null;           // own public.staff row; null = not loaded yet for this session
  var pendingCount = 0;    // admins only: staff waiting for approval
  var renderSeq = 0;       // bumps on every render so slow requests can't paint over a newer page

  // InBody Segmental Lean Analysis: [field, label key, max kg].
  var SEGMENTS = [
    ['lean_right_arm_kg', 'segRightArm', 30], ['lean_left_arm_kg', 'segLeftArm', 30], ['lean_trunk_kg', 'segTrunk', 100],
    ['lean_right_leg_kg', 'segRightLeg', 50], ['lean_left_leg_kg', 'segLeftLeg', 50]
  ];
  // InBody Body Balance Evaluation: [field, label key].
  var BALANCE_FIELDS = [['balance_upper', 'balUpper'], ['balance_lower', 'balLower'], ['balance_upper_lower', 'balUpperLower']];
  var BALANCE_LEVELS = ['balanced', 'slightly', 'extremely'];

  var NUMERIC_FIELDS = ['weight_kg', 'height_cm', 'bmi', 'smm_kg', 'fat_mass_kg', 'grip_right_kg', 'grip_left_kg',
    'sppb_tandem_s', 'sppb_gait_s', 'sppb_chair_s', 'sixmwt_m']
    .concat(SEGMENTS.map(function (s) { return s[0]; }));

  // Tests that can be marked "unable to assess": the reason (required) is saved in
  // <key>_unable_reason and the test's own fields are left empty.
  var UNABLE_TESTS = [
    { key: 'sarcf', label: 'SARC-F', fields: AWGS.SARC_F_ITEMS },
    { key: 'grip', label: 'Handgrip', fields: ['grip_right_kg', 'grip_left_kg'] },
    { key: 'inbody', label: 'BIA (InBody)', fields: ['height_cm', 'weight_kg', 'bmi', 'smm_kg', 'fat_mass_kg']
        .concat(SEGMENTS.map(function (s) { return s[0]; }), BALANCE_FIELDS.map(function (b) { return b[0]; })) },
    { key: 'sppb', label: 'SPPB', fields: ['sppb_side_by_side', 'sppb_semi_tandem', 'sppb_tandem_s',
        'sppb_gait_s', 'sppb_gait_unable', 'sppb_chair_s', 'sppb_chair_unable'] },
    { key: 'sixmwt', label: '6MWT', fields: ['sixmwt_m'] }
  ];

  // Helpers ------------------------------------------------------------------

  function esc(v) {
    return v === null || v === undefined ? '' : String(v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function dash(v) { return v === null || v === undefined || v === '' ? '–' : esc(v); }

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function fmtDate(iso) {
    if (!iso) return '–';
    var d = new Date(iso + 'T00:00:00');
    if (isNaN(d)) return esc(iso);
    return d.toLocaleDateString(I18N.lang === 'th' ? 'th-TH' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // Privacy: the website shows only the first 2 letters of the first and last name.
  // Full names stay in the edit form, the CSV export and the Google Sheet.
  function shortName(p) {
    var whole = (p.display_name || '').trim().split(/\s+/);
    var first = p.first_name || whole[0], last = p.last_name || whole.slice(1).join(' ');
    return [first, last].map(function (n) {
      // A letter keeps its vowel and tone marks, so Thai names are not cut mid-letter.
      return ((n || '').trim().match(/\P{M}[\p{M}ำ]*/gu) || []).slice(0, 2).join('');
    }).filter(Boolean).join(' ');
  }

  function sexLabel(sex) { return sex === 'M' ? t('male') : sex === 'F' ? t('female') : '–'; }
  function nationalityLabel(n) { return n === 'thai' ? t('thai') : n === 'foreign' ? t('foreign') : n || null; }
  function careLabel(c) { return c === 'ipd' ? t('ipd') : c === 'opd' ? t('opd') : null; }

  function tone(result) {
    if (result === 'no_sarcopenia' || result === 'case_negative') return 'ok';
    if (['possible', 'needs_assessment', 'low_mass_only', 'low_strength_only', 'at_risk'].indexOf(result) !== -1) return 'warn';
    if (result === 'sarcopenia' || result === 'severe') return 'bad';
    return '';
  }

  function badge(result) {
    return '<span class="badge ' + tone(result) + '">' + esc(t('results')[result] || result) + '</span>';
  }

  function stale(seq) { return seq !== renderSeq; }

  function latestFirst(a, b) {
    if (a.assessed_on !== b.assessed_on) return a.assessed_on < b.assessed_on ? 1 : -1;
    return a.created_at < b.created_at ? 1 : -1;
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  function showError(err) {
    main.innerHTML = '<div class="card"><p class="error">' + esc(t('errorPrefix') + (err && err.message ? err.message : err)) +
      '</p><a href="#/patients">' + esc(t('back')) + '</a></div>';
  }

  function showLoading() { main.innerHTML = '<p class="muted">' + esc(t('loading')) + '</p>'; }

  function numberField(name, label, opts) {
    opts = opts || {};
    return '<div class="field"><label for="f-' + name + '">' + esc(label) + '</label>' +
      '<input id="f-' + name + '" name="' + name + '" type="number" inputmode="decimal"' +
      ' step="' + (opts.step || '0.1') + '" min="' + opts.min + '" max="' + opts.max + '"' +
      (opts.value !== undefined && opts.value !== null ? ' value="' + esc(opts.value) + '"' : '') + '>' +
      (opts.hint ? '<span class="hint">' + esc(opts.hint) + '</span>' : '') + '</div>';
  }

  // Header & routing ---------------------------------------------------------

  function isApproved() { return !!me && me.status === 'approved'; }
  function isAdmin() { return isApproved() && me.role === 'admin'; }

  function updateHeader() {
    langBtn.textContent = t('langToggle');
    signoutBtn.textContent = t('signOut');
    signoutBtn.hidden = !session;
    userEmail.textContent = session ? session.user.email : '';
    nav.hidden = !isApproved();
    if (!isApproved()) return;
    var route = location.hash.replace(/^#\/?/, '').split('/')[0] || 'patients';
    function link(href, key, label) {
      return '<a href="' + href + '"' + (route === key || (key === 'patients' && /^(patient|assessment)$/.test(route)) ? ' aria-current="page"' : '') + '>' + label + '</a>';
    }
    nav.innerHTML =
      link('#/patients', 'patients', esc(t('patients'))) +
      (isAdmin() ? link('#/admin', 'admin', esc(t('adminNav')) + (pendingCount ? ' <span class="count">' + pendingCount + '</span>' : '')) : '') +
      link('#/account', 'account', esc(t('account')));
  }

  async function loadMe() {
    var res = await sb.from('staff').select('*').eq('user_id', session.user.id).maybeSingle();
    if (res.error) throw res.error;
    // No row means the account predates the sign-up trigger; treat it like a pending sign-up.
    return res.data || { user_id: session.user.id, email: session.user.email, status: 'pending', role: 'staff' };
  }

  async function refreshPendingCount() {
    if (!isAdmin()) return;
    var res = await sb.from('staff').select('user_id').eq('status', 'pending');
    if (res.error) return;
    pendingCount = res.data.length;
    updateHeader();
  }

  async function render() {
    var seq = ++renderSeq;
    updateHeader();
    window.scrollTo(0, 0);

    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !sb) return viewSetup();
    if (!session) return viewLogin();

    try {
      if (me === null) {
        showLoading();
        var row = await loadMe();
        if (stale(seq)) return;
        me = row;
        updateHeader();
      }
      if (!isApproved()) return viewStatus();
      refreshPendingCount();

      var parts = location.hash.replace(/^#\/?/, '').split('/');
      if (parts[0] === 'account') return viewAccount();
      if (parts[0] === 'staff' || parts[0] === 'physicians') return go('#/admin/' + parts[0]);  // old links
      if (parts[0] === 'admin') {
        if (!isAdmin()) return go('#/patients');
        if (parts[1] === 'staff') return await viewStaff(seq);
        if (parts[1] === 'physicians') return await viewPhysicians(seq);
        return await viewAdminSummary(seq);
      }
      if (parts[0] === '' || parts[0] === 'patients') {
        if (parts[1] === 'new') return await viewPatientForm(seq, null);
        return await viewPatients(seq);
      }
      if (parts[0] === 'patient' && parts[1]) {
        if (parts[2] === 'edit') return await viewPatientForm(seq, parts[1]);
        if (parts[2] === 'assess') return await viewAssessForm(seq, parts[1]);
        return await viewPatient(seq, parts[1]);
      }
      if (parts[0] === 'assessment' && parts[1] && parts[2] === 'edit') {
        if (!isAdmin()) return go('#/assessment/' + parts[1]);
        return await viewAssessForm(seq, null, parts[1]);
      }
      if (parts[0] === 'assessment' && parts[1]) return await viewAssessment(seq, parts[1]);
      go('#/patients');
    } catch (err) {
      if (!stale(seq)) showError(err);
    }
  }

  // Views: setup / auth ------------------------------------------------------

  function viewSetup() {
    main.innerHTML = '<div class="login-wrap card"><h1>' + esc(t('setupTitle')) + '</h1><p class="muted">' + esc(t('setupBody')) + '</p></div>';
  }

  // Signed in but not approved: pending, rejected or suspended.
  function viewStatus() {
    var title = me.status === 'rejected' ? t('rejectedTitle')
      : me.status === 'suspended' ? t('suspendedTitle') : t('pendingTitle');
    var body = me.status === 'pending' ? t('pendingBody') : t('contactAdmin');
    main.innerHTML =
      '<div class="login-wrap card stack"><h1>' + esc(title) + '</h1>' +
        '<p class="muted">' + esc(body) + '</p>' +
        '<p class="small">' + esc(me.display_name || '') + ' &lt;' + esc(me.email || session.user.email) + '&gt;</p>' +
        '<div class="form-actions"><button id="check-again" class="btn" type="button">' + esc(t('checkAgain')) + '</button>' +
        '<button id="status-signout" class="btn btn-ghost" type="button">' + esc(t('signOut')) + '</button></div>' +
      '</div>';
    document.getElementById('check-again').addEventListener('click', function () { me = null; render(); });
    document.getElementById('status-signout').addEventListener('click', function () { sb.auth.signOut(); });
  }

  var loginMode = 'signin';  // 'signin' | 'signup'

  function viewLogin() {
    var signup = loginMode === 'signup';
    main.innerHTML =
      '<div class="login-wrap">' +
        '<h1 class="login-title">' + esc(t('appName')) + '</h1>' +
        '<form id="login-form" class="card stack" novalidate>' +
          '<h2>' + esc(signup ? t('signUp') : t('signIn')) + '</h2>' +
          (signup ? '<div class="field"><label for="login-name">' + esc(t('fullName')) + '</label>' +
            '<input id="login-name" name="display_name" autocomplete="name" maxlength="80" required></div>' : '') +
          '<div class="field"><label for="login-email">' + esc(t('email')) + '</label>' +
            '<input id="login-email" name="email" type="email" autocomplete="username" required></div>' +
          '<div class="field"><label for="login-password">' + esc(t('password')) + '</label>' +
            '<input id="login-password" name="password" type="password" required minlength="' + (signup ? 8 : 1) + '"' +
            ' autocomplete="' + (signup ? 'new-password' : 'current-password') + '">' +
            (signup ? '<span class="hint">' + esc(t('passwordHint')) + '</span>' : '') + '</div>' +
          (signup ? '<div class="field"><label for="login-password2">' + esc(t('confirmPassword')) + '</label>' +
            '<input id="login-password2" name="password2" type="password" autocomplete="new-password" required></div>' : '') +
          '<p id="login-error" class="error small" hidden></p>' +
          '<p id="login-info" class="notice small" hidden></p>' +
          '<button class="btn" type="submit" style="width:100%">' + esc(signup ? t('signUp') : t('signIn')) + '</button>' +
          (signup ? '' : '<details class="small"><summary class="muted">' + esc(t('forgotPassword')) + '</summary>' +
            '<p class="muted" style="margin:6px 0 0">' + esc(t('forgotPasswordHelp')) + '</p></details>') +
        '</form>' +
        '<p class="center small">' + esc(signup ? t('haveAccount') : t('noAccount')) +
          ' <a href="#" id="toggle-mode">' + esc(signup ? t('signIn') : t('signUp')) + '</a></p>' +
      '</div>';

    document.getElementById('toggle-mode').addEventListener('click', function (e) {
      e.preventDefault();
      loginMode = signup ? 'signin' : 'signup';
      viewLogin();
    });

    var form = document.getElementById('login-form');
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = form.querySelector('button[type=submit]');
      var errEl = document.getElementById('login-error');
      var infoEl = document.getElementById('login-info');
      var idle = btn.textContent;
      function fail(msg) {
        btn.disabled = false;
        btn.textContent = idle;
        errEl.textContent = msg;
        errEl.hidden = false;
      }
      errEl.hidden = true;
      infoEl.hidden = true;
      if (!form.checkValidity()) return form.reportValidity();
      var email = form.email.value.trim(), password = form.password.value;

      if (signup) {
        if (password.length < 8) return fail(t('passwordTooShort'));
        if (password !== form.password2.value) return fail(t('passwordMismatch'));
        btn.disabled = true;
        btn.textContent = t('signingUp');
        var up = await sb.auth.signUp({
          email: email, password: password,
          options: { data: { display_name: form.display_name.value.trim() } }
        });
        if (up.error) return fail(/registered|exists/i.test(up.error.message) ? t('emailTaken') : t('errorPrefix') + up.error.message);
        if (!up.data.session) {
          // Email confirmation is switched on in Supabase: nothing to render until they confirm.
          btn.disabled = false;
          btn.textContent = idle;
          infoEl.textContent = t('checkEmail');
          infoEl.hidden = false;
        }
        loginMode = 'signin';
        return;  // With a session, onAuthStateChange re-renders into the pending screen.
      }

      btn.disabled = true;
      btn.textContent = t('signingIn');
      var res = await sb.auth.signInWithPassword({ email: email, password: password });
      if (res.error) fail(t('signInFailed'));
      // On success onAuthStateChange re-renders.
    });
  }

  function viewAccount() {
    main.innerHTML =
      '<h1>' + esc(t('account')) + '</h1>' +
      '<div class="card"><div class="info-grid">' +
        '<div><div class="k">' + esc(t('fullName')) + '</div><div class="v">' + dash(me.display_name) + '</div></div>' +
        '<div><div class="k">' + esc(t('email')) + '</div><div class="v">' + esc(session.user.email) + '</div></div>' +
        '<div><div class="k">' + esc(t('role')) + '</div><div class="v">' + esc(t('roles')[me.role]) + '</div></div>' +
      '</div></div>' +
      '<form id="password-form" class="card stack" style="max-width:420px" novalidate>' +
        '<h2>' + esc(t('changePassword')) + '</h2>' +
        '<div class="field"><label for="f-pw1">' + esc(t('newPassword')) + '</label>' +
          '<input id="f-pw1" name="pw1" type="password" autocomplete="new-password" minlength="8" required>' +
          '<span class="hint">' + esc(t('passwordHint')) + '</span></div>' +
        '<div class="field"><label for="f-pw2">' + esc(t('confirmPassword')) + '</label>' +
          '<input id="f-pw2" name="pw2" type="password" autocomplete="new-password" required></div>' +
        '<p id="pw-error" class="error small" hidden></p>' +
        '<p id="pw-ok" class="notice small" hidden></p>' +
        '<div class="form-actions"><button class="btn" type="submit">' + esc(t('save')) + '</button></div>' +
      '</form>';

    var form = document.getElementById('password-form');
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var errEl = document.getElementById('pw-error'), okEl = document.getElementById('pw-ok');
      var btn = form.querySelector('button[type=submit]');
      errEl.hidden = true;
      okEl.hidden = true;
      if (form.pw1.value.length < 8) { errEl.textContent = t('passwordTooShort'); errEl.hidden = false; return; }
      if (form.pw1.value !== form.pw2.value) { errEl.textContent = t('passwordMismatch'); errEl.hidden = false; return; }
      btn.disabled = true;
      var res = await sb.auth.updateUser({ password: form.pw1.value });
      btn.disabled = false;
      if (res.error) { errEl.textContent = t('errorPrefix') + res.error.message; errEl.hidden = false; return; }
      form.reset();
      okEl.textContent = t('passwordChanged');
      okEl.hidden = false;
    });
  }

  // Views: patients ----------------------------------------------------------

  // Age on a date: from the entered age plus whole years since it was recorded
  // (or from birth_date on older records).
  function patientAge(p, onDate) {
    if (p.birth_date) return AWGS.ageOn(p.birth_date, onDate);
    if (p.age_years === null || p.age_years === undefined) return null;
    var since = AWGS.ageOn(p.age_recorded_on || (p.created_at || '').slice(0, 10) || today(), onDate);
    return p.age_years + (since || 0);
  }

  // id -> physician row, for showing names next to patients.
  async function loadPhysicians() {
    var res = await sb.from('physicians').select('*').order('name');
    if (res.error) throw res.error;
    var byId = {};
    res.data.forEach(function (d) { byId[d.id] = d; });
    return { list: res.data, byId: byId };
  }

  // A patient's physician: one from the list, or the name typed under "Other".
  function physicianName(docs, p) {
    if (p.physician_id && docs.byId[p.physician_id]) return docs.byId[p.physician_id].name;
    return p.physician_other || null;
  }

  async function viewPatients(seq) {
    showLoading();
    var results = await Promise.all([
      sb.from('patients')
        .select('id, code, display_name, first_name, last_name, sex, birth_date, age_years, age_recorded_on, physician_id, physician_other, created_at, assessments(assessed_on, result, created_at)')
        .order('created_at', { ascending: false }),
      loadPhysicians()
    ]);
    if (stale(seq)) return;
    var res = results[0], docs = results[1];
    if (res.error) throw res.error;
    var patients = res.data.map(function (p) {
      p.latest = p.assessments.slice().sort(latestFirst)[0] || null;
      p.doctor = physicianName(docs, p);
      return p;
    });

    main.innerHTML =
      '<div class="page-head"><h1>' + esc(t('patients')) + '</h1>' +
        '<div class="actions"><a class="btn" href="#/patients/new">+ ' + esc(t('newPatient')) + '</a></div></div>' +
      '<div class="card">' +
        '<input id="patient-search" class="search" type="search" placeholder="' + esc(t('searchPatients')) + '" aria-label="' + esc(t('searchPatients')) + '">' +
        '<div class="table-wrap" style="margin-top:12px"><table>' +
          '<thead><tr><th>' + esc(t('code')) + '</th><th>' + esc(t('fullName')) + '</th>' +
          '<th class="hide-sm">' + esc(t('sex')) + '</th><th class="num hide-sm">' + esc(t('age')) + '</th>' +
          '<th class="hide-sm">' + esc(t('physician')) + '</th>' +
          '<th>' + esc(t('lastAssessment')) + '</th></tr></thead>' +
          '<tbody id="patient-rows"></tbody></table></div>' +
      '</div>';

    var rows = document.getElementById('patient-rows');
    function paint(q) {
      q = q.trim().toLowerCase();
      var digits = q.replace(/\D/g, '');  // lets "1234" find HN 12-34-xxxxxx
      var list = patients.filter(function (p) {
        return !q || [p.code, p.display_name, p.doctor].some(function (v) { return (v || '').toLowerCase().indexOf(q) !== -1; }) ||
          (digits.length >= 2 && digits === q.replace(/[\s-]/g, '') && p.code.replace(/\D/g, '').indexOf(digits) !== -1);
      });
      if (!list.length) {
        rows.innerHTML = '<tr><td colspan="6" class="muted center">' + esc(patients.length ? t('notFound') : t('noPatients')) + '</td></tr>';
        return;
      }
      rows.innerHTML = list.map(function (p) {
        return '<tr class="clickable" data-id="' + esc(p.id) + '">' +
          '<td><a href="#/patient/' + esc(p.id) + '">' + esc(p.code) + '</a></td>' +
          '<td>' + dash(shortName(p)) + '</td>' +
          '<td class="hide-sm">' + esc(sexLabel(p.sex)) + '</td>' +
          '<td class="num hide-sm">' + dash(patientAge(p)) + '</td>' +
          '<td class="hide-sm">' + dash(p.doctor) + '</td>' +
          '<td>' + (p.latest ? badge(p.latest.result) + ' <span class="muted small">' + fmtDate(p.latest.assessed_on) + '</span>'
                             : '<span class="muted small">' + esc(t('neverAssessed')) + '</span>') + '</td>' +
          '</tr>';
      }).join('');
    }
    paint('');
    document.getElementById('patient-search').addEventListener('input', function (e) { paint(e.target.value); });
    rows.addEventListener('click', function (e) {
      var tr = e.target.closest('tr[data-id]');
      if (tr && !e.target.closest('a')) go('#/patient/' + tr.dataset.id);
    });
  }

  async function viewPatientForm(seq, id) {
    showLoading();
    var results = await Promise.all([
      id ? sb.from('patients').select('*').eq('id', id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      loadPhysicians()
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    if (id && !results[0].data) return showError(t('notFound'));
    var p = results[0].data || { code: '', first_name: '', last_name: '', sex: '', nationality: 'thai', diagnosis: '', physician_id: null, physician_other: '' };
    var docs = results[1];
    var currentAge = id ? patientAge(p) : null;
    // Active doctors, plus this patient's doctor even if since hidden.
    var doctorOptions = docs.list.filter(function (d) { return d.active || d.id === p.physician_id; });
    var backHref = id ? '#/patient/' + esc(id) : '#/patients';

    main.innerHTML =
      '<a class="back-link" href="' + backHref + '">← ' + esc(t('back')) + '</a>' +
      '<h1>' + esc(id ? t('editPatient') : t('newPatient')) + '</h1>' +
      '<form id="patient-form" class="card" novalidate>' +
        '<div class="form-grid">' +
          '<div class="field"><label for="f-code">' + esc(t('code')) + ' *</label>' +
            '<input id="f-code" name="code" required inputmode="numeric" autocomplete="off" maxlength="12"' +
            ' pattern="[0-9]{2}-[0-9]{2}-[0-9]{6}" placeholder="xx-xx-xxxxxx" value="' + esc(p.code) + '">' +
            '<span class="hint">' + esc(t('hnHint')) + '</span></div>' +
          '<div class="field"><label for="f-first">' + esc(t('firstName')) + ' *</label>' +
            '<input id="f-first" name="first_name" required maxlength="60" autocomplete="off" value="' + esc(p.first_name) + '"></div>' +
          '<div class="field"><label for="f-last">' + esc(t('lastName')) + ' *</label>' +
            '<input id="f-last" name="last_name" required maxlength="60" autocomplete="off" value="' + esc(p.last_name) + '"></div>' +
          '<div class="field"><label for="f-age">' + esc(t('ageYears')) + ' *</label>' +
            '<input id="f-age" name="age" type="number" inputmode="numeric" required min="0" max="130" step="1" value="' + esc(currentAge) + '">' +
            '<span class="hint">' + esc(t('ageHint')) + '</span></div>' +
          '<div class="field"><span class="label">' + esc(t('sex')) + ' *</span><div class="radio-row">' +
            '<label><input type="radio" name="sex" value="M" required' + (p.sex === 'M' ? ' checked' : '') + '> ' + esc(t('male')) + '</label>' +
            '<label><input type="radio" name="sex" value="F"' + (p.sex === 'F' ? ' checked' : '') + '> ' + esc(t('female')) + '</label>' +
          '</div></div>' +
          '<div class="field"><label for="f-doctor">' + esc(t('physician')) + ' *</label>' +
            '<select id="f-doctor" name="physician_id" required><option value="">' + esc(t('choosePhysician')) + '</option>' +
            doctorOptions.map(function (d) {
              return '<option value="' + esc(d.id) + '"' + (d.id === p.physician_id ? ' selected' : '') + '>' + esc(d.name) + '</option>';
            }).join('') +
            '<option value="other"' + (p.physician_other ? ' selected' : '') + '>' + esc(t('otherPhysician')) + '</option></select>' +
            '<input id="f-doctor-other" name="physician_other" maxlength="120" autocomplete="off" style="margin-top:6px"' +
            ' placeholder="' + esc(t('otherPhysicianPh')) + '" aria-label="' + esc(t('otherPhysicianPh')) + '" value="' + esc(p.physician_other) + '"></div>' +
          '<div class="field"><span class="label">' + esc(t('nationality')) + '</span><div class="radio-row">' +
            '<label><input type="radio" name="nationality" value="thai"' + (p.nationality === 'thai' ? ' checked' : '') + '> ' + esc(t('thai')) + '</label>' +
            '<label><input type="radio" name="nationality" value="foreign"' + (p.nationality === 'foreign' ? ' checked' : '') + '> ' + esc(t('foreign')) + '</label>' +
          '</div></div>' +
          '<div class="field"><span class="label">' + esc(t('careSetting')) + ' *</span><div class="radio-row">' +
            '<label><input type="radio" name="care_setting" value="opd" required' + (p.care_setting === 'opd' ? ' checked' : '') + '> ' + esc(t('opd')) + '</label>' +
            '<label><input type="radio" name="care_setting" value="ipd"' + (p.care_setting === 'ipd' ? ' checked' : '') + '> ' + esc(t('ipd')) + '</label>' +
          '</div></div>' +
        '</div>' +
        '<div class="field" style="margin-top:12px"><label for="f-diagnosis">' + esc(t('diagnosis')) + '</label>' +
          '<textarea id="f-diagnosis" name="diagnosis" maxlength="1000">' + esc(p.diagnosis) + '</textarea></div>' +
        '<p id="form-error" class="error small" hidden></p>' +
        '<div class="form-actions"><button class="btn" type="submit">' + esc(t('save')) + '</button>' +
          '<a class="btn btn-ghost" href="' + backHref + '">' + esc(t('cancel')) + '</a></div>' +
      '</form>';

    var form = document.getElementById('patient-form');
    // Type digits only; dashes are inserted as xx-xx-xxxxxx.
    form.code.addEventListener('input', function () {
      var d = form.code.value.replace(/\D/g, '').slice(0, 10);
      form.code.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('-');
      form.code.setCustomValidity('');
    });
    // "Other" reveals a required box for typing the physician's name.
    function syncOtherDoctor() {
      var other = form.physician_id.value === 'other';
      form.physician_other.hidden = !other;
      form.physician_other.required = other;
    }
    form.physician_id.addEventListener('change', function () {
      syncOtherDoctor();
      if (form.physician_id.value === 'other') form.physician_other.focus();
    });
    syncOtherDoctor();
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = form.querySelector('button[type=submit]');
      var errEl = document.getElementById('form-error');
      form.code.setCustomValidity(form.code.validity.patternMismatch ? t('hnInvalid') : '');
      if (!form.checkValidity()) return form.reportValidity();
      var age = Number(form.age.value);
      var first = form.first_name.value.trim(), last = form.last_name.value.trim();
      var payload = {
        code: form.code.value.trim(),
        first_name: first,
        last_name: last,
        display_name: first + ' ' + last,
        sex: form.sex.value,
        physician_id: form.physician_id.value && form.physician_id.value !== 'other' ? form.physician_id.value : null,
        physician_other: form.physician_id.value === 'other' ? form.physician_other.value.trim() : null,
        nationality: form.nationality.value || null,
        care_setting: form.care_setting.value || null,
        diagnosis: form.diagnosis.value.trim() || null
      };
      // Only re-anchor the age when it was changed, so it keeps counting up from the original entry.
      if (age !== currentAge) {
        payload.age_years = age;
        payload.age_recorded_on = today();
        payload.birth_date = null;
      }
      btn.disabled = true;
      btn.textContent = t('saving');
      var res = id
        ? await sb.from('patients').update(payload).eq('id', id).select('id').single()
        : await sb.from('patients').insert(payload).select('id').single();
      if (res.error) {
        btn.disabled = false;
        btn.textContent = t('save');
        errEl.textContent = res.error.code === '23505' ? t('codeTaken') : t('errorPrefix') + res.error.message;
        errEl.hidden = false;
        return;
      }
      go('#/patient/' + res.data.id);
    });
  }

  async function viewPatient(seq, id) {
    showLoading();
    var results = await Promise.all([
      sb.from('patients').select('*').eq('id', id).maybeSingle(),
      sb.from('assessments').select('*').eq('patient_id', id),
      loadPhysicians()
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    if (results[1].error) throw results[1].error;
    var p = results[0].data;
    if (!p) return showError(t('notFound'));
    var list = results[1].data.sort(latestFirst);
    var age = patientAge(p);

    main.innerHTML =
      '<a class="back-link" href="#/patients">← ' + esc(t('patients')) + '</a>' +
      '<div class="page-head"><h1>' + esc(p.code) + (shortName(p) ? ' · ' + esc(shortName(p)) : '') + '</h1>' +
        '<div class="actions">' +
          '<a class="btn" href="#/patient/' + esc(p.id) + '/assess">+ ' + esc(t('newAssessment')) + '</a>' +
          '<a class="btn btn-ghost" href="#/patient/' + esc(p.id) + '/edit">' + esc(t('edit')) + '</a>' +
          '<button id="delete-patient" class="btn btn-danger" type="button">' + esc(t('del')) + '</button>' +
        '</div></div>' +
      '<div class="card"><div class="info-grid">' +
        '<div><div class="k">' + esc(t('age')) + '</div><div class="v">' + (age === null ? '–' : age + ' ' + esc(t('years'))) + '</div></div>' +
        '<div><div class="k">' + esc(t('sex')) + '</div><div class="v">' + esc(sexLabel(p.sex)) + '</div></div>' +
        '<div><div class="k">' + esc(t('physician')) + '</div><div class="v">' + dash(physicianName(results[2], p)) + '</div></div>' +
        '<div><div class="k">' + esc(t('nationality')) + '</div><div class="v">' + dash(nationalityLabel(p.nationality)) + '</div></div>' +
        '<div><div class="k">' + esc(t('careSetting')) + '</div><div class="v">' + dash(careLabel(p.care_setting)) + '</div></div>' +
      '</div>' +
      (p.diagnosis ? '<div class="k small muted" style="margin-top:12px">' + esc(t('diagnosis')) + '</div>' +
        '<p style="margin:2px 0 0;white-space:pre-wrap">' + esc(p.diagnosis) + '</p>' : '') + '</div>' +
      '<div class="card"><h2>' + esc(t('assessments')) + '</h2>' +
        (list.length ? '<div class="table-wrap"><table><thead><tr>' +
          '<th>' + esc(t('assessedOn')) + '</th><th>' + esc(t('liveResult')) + '</th>' +
          '<th class="num">SARC-F</th>' +
          '<th class="num">' + esc(t('grip')) + '</th><th class="num hide-sm">SPPB</th></tr></thead><tbody>' +
          list.map(function (a) {
            return '<tr class="clickable" data-id="' + esc(a.id) + '">' +
              '<td class="nowrap"><a href="#/assessment/' + esc(a.id) + '">' + fmtDate(a.assessed_on) + '</a>' + (a.visit_type === 'reassessment' ? '<div class="muted small">' + esc(t('visit_reassessment')) + '</div>' : '') + '</td>' +
              '<td>' + badge(a.result) + '</td>' +
              '<td class="num">' + dash(AWGS.sarcFTotal(a)) + '</td>' +
              '<td class="num">' + dash(a.grip_kg) + '</td>' +
              '<td class="num hide-sm">' + dash(a.sppb) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="muted">' + esc(t('noAssessments')) + '</p>') +
      '</div>' +
      '<div id="outcome-card" class="card" hidden></div>';

    document.getElementById('delete-patient').addEventListener('click', async function () {
      if (!confirm(t('confirmDeletePatient'))) return;
      var res = await sb.from('patients').delete().eq('id', p.id);
      if (res.error) return showError(res.error);
      go('#/patients');
    });
    main.querySelectorAll('tr[data-id]').forEach(function (tr) {
      tr.addEventListener('click', function (e) {
        if (!e.target.closest('a')) go('#/assessment/' + tr.dataset.id);
      });
    });

    renderOutcomes(p, list.slice().reverse());
  }

  // Views: PM&R physicians (admins) -----------------------------------------

  async function viewPhysicians(seq) {
    showLoading();
    var docs = await loadPhysicians();
    if (stale(seq)) return;

    main.innerHTML =
      adminTabs('physicians') +
      '<form id="doctor-form" class="card toolbar" novalidate>' +
        '<input id="doctor-name" name="name" required maxlength="120" placeholder="' + esc(t('physicianNamePh')) + '" aria-label="' + esc(t('physician')) + '" style="flex:1;min-width:200px">' +
        '<button class="btn" type="submit">+ ' + esc(t('addPhysician')) + '</button>' +
        '<p id="doctor-error" class="error small" hidden style="flex-basis:100%;margin:0"></p>' +
      '</form>' +
      '<div class="card"><div class="table-wrap"><table><thead><tr>' +
        '<th>' + esc(t('physician')) + '</th><th>' + esc(t('status')) + '</th><th></th></tr></thead><tbody>' +
        (docs.list.length ? docs.list.map(function (d) {
          return '<tr><td>' + esc(d.name) + '</td>' +
            '<td>' + (d.active ? '<span class="badge ok">' + esc(t('shown')) + '</span>' : '<span class="badge">' + esc(t('hidden')) + '</span>') + '</td>' +
            '<td><div class="row-actions">' +
              '<button type="button" class="btn btn-sm btn-ghost" data-action="rename" data-id="' + esc(d.id) + '">' + esc(t('edit')) + '</button>' +
              '<button type="button" class="btn btn-sm btn-ghost" data-action="toggle" data-id="' + esc(d.id) + '">' + esc(d.active ? t('hide') : t('show')) + '</button>' +
            '</div></td></tr>';
        }).join('') : '<tr><td colspan="3" class="muted center">' + esc(t('noDoctors')) + '</td></tr>') +
      '</tbody></table></div><p class="muted small" style="margin:10px 0 0">' + esc(t('hideHint')) + '</p></div>';

    var form = document.getElementById('doctor-form');
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var errEl = document.getElementById('doctor-error');
      var name = form.name.value.trim();
      if (!name) return;
      var r = await sb.from('physicians').insert({ name: name }).select('id').single();
      if (r.error) {
        errEl.textContent = r.error.code === '23505' ? t('physicianTaken') : t('errorPrefix') + r.error.message;
        errEl.hidden = false;
        return;
      }
      render();
    });

    main.querySelector('tbody').addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var d = docs.byId[btn.dataset.id], r;
      if (btn.dataset.action === 'rename') {
        var name = prompt(t('physician'), d.name);
        if (name === null || !name.trim() || name.trim() === d.name) return;
        r = await sb.from('physicians').update({ name: name.trim() }).eq('id', d.id);
      } else {
        r = await sb.from('physicians').update({ active: !d.active }).eq('id', d.id);
      }
      if (r.error) return alert(r.error.code === '23505' ? t('physicianTaken') : t('errorPrefix') + r.error.message);
      render();
    });
  }

  // Cut-offs for a patient's age band; 65+ when the age is unknown or under 50 (charts only).
  function cutoffsFor(age) {
    return AWGS.CUTOFFS[AWGS.band(age)] || AWGS.CUTOFFS['65+'];
  }

  // Outcome bar charts on the patient page: one chart per test, one bar per visit.
  // Visits can be toggled so any two (or more) can be compared, e.g. visit 1 vs visit 3.
  function renderOutcomes(p, chronological) {
    var box = document.getElementById('outcome-card');
    var MC = AWGS.MEANINGFUL_CHANGE;
    var c = cutoffsFor(patientAge(p));
    var measures = [
      { key: 'grip_kg', label: t('grip'), unit: t('kg'), digits: 1, sign: 1, mcid: null, cutoff: c.grip[p.sex], low: function (v) { return v < c.grip[p.sex]; }, op: '<' },
      { key: 'sppb_gait_s', label: 'SPPB: ' + t('sppbGait') + ' (s)', unit: t('secShort'), digits: 2, sign: -1, mcid: null, cutoff: null, low: function () { return false; }, op: '' },
      { key: 'sppb_chair_s', label: 'SPPB: ' + t('sppbChair') + ' (s)', unit: t('secShort'), digits: 2, sign: -1, mcid: null, cutoff: null, low: function () { return false; }, op: '' },
      { key: 'sppb', label: t('sppb'), unit: t('pointsShort'), digits: 0, sign: 1, mcid: MC.sppb, cutoff: c.sppb, low: function (v) { return c.sppb !== null && v <= c.sppb; }, op: '≤', max: 12 },
      { key: 'smm_kg', label: t('smm'), unit: t('kg'), digits: 1, sign: 1, mcid: null, cutoff: null, low: function () { return false; }, op: '' },
      { key: 'asmi', label: 'ASMI (BIA)', unit: 'kg/m²', digits: 2, sign: 1, mcid: null, cutoff: c.asmi.BIA[p.sex], low: function (v) { return v < c.asmi.BIA[p.sex]; }, op: '<' },
      { key: 'sixmwt_m', label: t('sixmwt'), unit: 'm', digits: 0, sign: 1, mcid: null, cutoff: null, low: function () { return false; }, op: '' }
    ];
    var has = function (a, k) { return a[k] !== null && a[k] !== undefined; };
    var visits = chronological.map(function (a, i) { return { n: i + 1, a: a }; })
      .filter(function (v) { return measures.some(function (m) { return has(v.a, m.key); }); });
    if (!visits.length) return;
    box.hidden = false;
    var selected = visits.map(function (v) { return v.n; });

    function paint() {
      var chosen = visits.filter(function (v) { return selected.indexOf(v.n) !== -1; });
      box.querySelector('.visit-chips').innerHTML = visits.map(function (v) {
        return '<label class="chip"><input type="checkbox" value="' + v.n + '"' + (selected.indexOf(v.n) !== -1 ? ' checked' : '') + '> ' +
          esc(t('visitN').replace('{n}', v.n)) + ' <span class="muted">' + fmtDate(v.a.assessed_on) + '</span></label>';
      }).join('');

      box.querySelector('.outcome-charts').innerHTML = measures.map(function (m) {
        var pts = chosen.filter(function (v) { return has(v.a, m.key); });
        if (!pts.length) return '';
        var vals = pts.map(function (v) { return Number(v.a[m.key]); });
        var top = m.max || Math.max.apply(null, vals.concat(m.cutoff === null ? [] : [m.cutoff])) * 1.15 || 1;
        var cutPct = m.cutoff === null ? null : Math.min(100, m.cutoff / top * 100);

        var summary = '';
        if (pts.length >= 2) {
          var first = pts[0], last = pts[pts.length - 1];
          var change = Number(last.a[m.key]) - Number(first.a[m.key]);
          var gain = change * m.sign, verdict = '', cls = '';
          if (m.mcid !== null) {
            if (gain >= m.mcid - 1e-9) { verdict = t('out_better'); cls = 'ok'; }
            else if (gain <= -m.mcid + 1e-9) { verdict = t('out_worse'); cls = 'bad'; }
            else verdict = t('out_same');
          }
          summary = '<p class="out-summary">' + esc(t('visitN').replace('{n}', first.n) + ' → ' + t('visitN').replace('{n}', last.n)) + ': ' +
            '<strong>' + (change > 0 ? '+' : '') + change.toFixed(m.digits) + ' ' + esc(m.unit) + '</strong>' +
            (verdict ? ' · <span class="interp ' + cls + '">' + esc(verdict) + '</span> <span class="muted">(' + esc(t('mcidIs').replace('{v}', m.mcid + ' ' + m.unit)) + ')</span>'
                     : ' <span class="muted">(' + esc(t('outNoMcid')) + ')</span>') + '</p>';
        }

        return '<div class="out-chart"><h3>' + esc(m.label) + '</h3>' +
          '<div class="obars" role="img" aria-label="' + esc(m.label + ': ' + pts.map(function (v) { return t('visitN').replace('{n}', v.n) + ' ' + v.a[m.key]; }).join(', ')) + '">' +
            (cutPct !== null ? '<div class="obar-cut" style="bottom:' + cutPct + '%"><span>' + esc(t('cutoff') + ' ' + m.op + ' ' + m.cutoff) + '</span></div>' : '') +
            pts.map(function (v) {
              var val = Number(v.a[m.key]), low = m.low(val);
              return '<div class="obar" title="' + esc(t('visitN').replace('{n}', v.n) + ' · ' + fmtDate(v.a.assessed_on) + ': ' + val + ' ' + m.unit) + '">' +
                '<span class="obar-col"><span class="obar-fill" style="height:' + Math.max(2, val / top * 100) + '%">' +
                '<span class="obar-value' + (low ? ' low' : '') + '">' + val.toFixed(m.digits) + '</span></span></span>' +
                '<span class="obar-label">' + esc(t('visitN').replace('{n}', v.n)) + '</span></div>';
            }).join('') +
          '</div>' + summary + '</div>';
      }).join('') || '<p class="muted">' + esc(t('outNoData')) + '</p>';
    }

    box.innerHTML = '<h2>' + esc(t('outTitle')) + '</h2>' +
      '<div class="toolbar" style="justify-content:flex-start">' +
        '<button type="button" class="btn btn-sm btn-ghost" data-pick="all">' + esc(t('pickAll')) + '</button>' +
        '<button type="button" class="btn btn-sm btn-ghost" data-pick="ends">' + esc(t('pickFirstLast')) + '</button>' +
      '</div>' +
      '<div class="chips visit-chips"></div><div class="outcome-charts"></div>';

    box.querySelector('.visit-chips').addEventListener('change', function (e) {
      var n = Number(e.target.value);
      if (e.target.checked) selected.push(n);
      else selected = selected.filter(function (x) { return x !== n; });
      selected.sort(function (a, b) { return a - b; });
      paint();
    });
    box.querySelector('.toolbar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-pick]');
      if (!b) return;
      selected = b.dataset.pick === 'all' ? visits.map(function (v) { return v.n; })
        : [visits[0].n, visits[visits.length - 1].n].filter(function (x, i, arr) { return arr.indexOf(x) === i; });
      paint();
    });
    paint();
  }

  // Views: assessments -------------------------------------------------------

  // "Unable to assess" checkbox with a required reason; ticking it folds #body-<key>.
  function unableField(key) {
    return '<div class="unable"><label class="check"><input type="checkbox" name="' + key + '_unable"> ' + esc(t('unableAssess')) + '</label>' +
      '<div class="field" id="reason-' + key + '" hidden><label for="f-' + key + '-reason">' + esc(t('unableReason')) + '</label>' +
        '<input id="f-' + key + '-reason" name="' + key + '_unable_reason" maxlength="300" autocomplete="off" required disabled></div></div>';
  }

  // SARC-F is not part of a reassessment, so it cannot be "unable" there.
  function isUnable(form, key) {
    var visit = form.querySelector('input[name="visit_type"]:checked');
    return form[key + '_unable'].checked && !(key === 'sarcf' && visit && visit.value === 'reassessment');
  }

  function readAssessment(form) {
    var a = { assessed_on: form.assessed_on.value || today() };
    NUMERIC_FIELDS.forEach(function (k) {
      var v = form[k].value;
      a[k] = v === '' ? null : Number(v);
    });
    a.visit_type = (form.querySelector('input[name="visit_type"]:checked') || {}).value || 'initial';
    AWGS.SARC_F_ITEMS.forEach(function (k) {
      var checked = form.querySelector('input[name="' + k + '"]:checked');
      a[k] = checked && a.visit_type === 'initial' ? Number(checked.value) : null;  // no SARC-F on reassessment
    });
    BALANCE_FIELDS.forEach(function (b) { a[b[0]] = form[b[0]].value || null; });
    // SPPB balance: a position not held for 10 s ends the test, so later parts are not recorded.
    var yesNo = function (v) { return v === '' ? null : v === '1'; };
    a.sppb_side_by_side = yesNo(form.sppb_side_by_side.value);
    a.sppb_semi_tandem = a.sppb_side_by_side ? yesNo(form.sppb_semi_tandem.value) : null;
    if (!a.sppb_semi_tandem) a.sppb_tandem_s = null;
    a.sppb_gait_unable = form.sppb_gait_unable.checked || null;
    a.sppb_chair_unable = form.sppb_chair_unable.checked || null;
    if (a.sppb_gait_unable) a.sppb_gait_s = null;
    if (a.sppb_chair_unable) a.sppb_chair_s = null;
    // Nothing is recorded for a test that could not be assessed, or for InBody left out of a reassessment.
    UNABLE_TESTS.forEach(function (u) {
      var unable = isUnable(form, u.key);
      a[u.key + '_unable_reason'] = unable ? form[u.key + '_unable_reason'].value.trim() || null : null;
      if (unable || (u.key === 'inbody' && a.visit_type === 'reassessment' && !form.do_inbody.checked)) {
        u.fields.forEach(function (k) { a[k] = null; });
      }
    });
    // Muscle mass comes from InBody (BIA): ASM = both arms + both legs of Segmental Lean Analysis.
    a.asm_kg = AWGS.asmFromSegments(a);
    a.asm_method = a.asm_kg === null ? null : 'BIA';
    a.asmi = null;  // derived by AWGS.evaluate from ASM and height
    a.grip_kg = AWGS.bestGrip(a.grip_right_kg, a.grip_left_kg);
    a.sppb = AWGS.sppbScore(a).total;
    a.notes = form.notes.value.trim() || null;
    return a;
  }

  // The reverse of readAssessment: puts a saved assessment back into the form.
  function fillAssessment(form, a) {
    var has = function (k) { return a[k] !== null && a[k] !== undefined; };
    var check = function (name, value) {
      var el = form.querySelector('input[name="' + name + '"][value="' + value + '"]');
      if (el) el.checked = true;
    };
    form.assessed_on.value = a.assessed_on;
    check('visit_type', a.visit_type || 'initial');
    NUMERIC_FIELDS.forEach(function (k) { form[k].value = has(k) ? a[k] : ''; });
    AWGS.SARC_F_ITEMS.forEach(function (k) { if (has(k)) check(k, a[k]); });
    BALANCE_FIELDS.forEach(function (b) { form[b[0]].value = a[b[0]] || ''; });
    ['sppb_side_by_side', 'sppb_semi_tandem'].forEach(function (k) { form[k].value = has(k) ? (a[k] ? '1' : '0') : ''; });
    ['sppb_gait_unable', 'sppb_chair_unable'].forEach(function (k) { form[k].checked = a[k] === true; });
    UNABLE_TESTS.forEach(function (u) {
      var why = a[u.key + '_unable_reason'];
      form[u.key + '_unable'].checked = !!why;
      form[u.key + '_unable_reason'].value = why || '';
      if (u.key === 'inbody') form.do_inbody.checked = u.fields.some(has);
    });
    form.notes.value = a.notes || '';
  }

  function flagRow(label, state, detail, words) {
    words = words || [t('low'), t('normal')];
    var cls = state === null ? 'flag-na' : state ? 'flag-low' : 'flag-ok';
    var text = state === null ? t('notDone') : state ? words[0] : words[1];
    return '<li><span>' + esc(label) + (detail ? ' <span class="muted small">' + esc(detail) + '</span>' : '') + '</span>' +
      '<span class="' + cls + '">' + esc(text) + '</span></li>';
  }

  // Interpretation of one test per the AWGS 2025 material: { tone: 'ok'|'bad'|'', text }.
  // key: 'grip' | 'sts' | 'gait' | 'sppb'. r: AWGS.evaluate result. Returns null when not done.
  function interpret(key, a, r, age, sex) {
    var c = AWGS.CUTOFFS[r.band] || null;
    if (key === 'grip') {
      if (r.lowStrength === null) return null;
      return r.lowStrength
        ? { tone: 'bad', text: t('interpGripLow').replace('{c}', c.grip[sex]) }
        : { tone: 'ok', text: t('interpGripNormal').replace('{c}', c.grip[sex]) };
    }
    if (key === 'sts') {
      if (r.lowChairStand === null) return null;
      return r.lowChairStand ? { tone: 'bad', text: t('interpStsLow') } : { tone: 'ok', text: t('interpStsNormal') };
    }
    if (key === 'gait') {
      if (r.lowGaitSpeed === null) return null;
      return r.lowGaitSpeed
        ? { tone: 'bad', text: t('interpGaitLow').replace('{c}', c.gaitSpeed.toFixed(1)) }
        : { tone: 'ok', text: t('interpGaitNormal').replace('{c}', c.gaitSpeed.toFixed(1)) };
    }
    if (key === 'sppb') {
      var band = AWGS.sppbBand(a.sppb);
      if (!band) return null;
      return { tone: band === 'high' ? 'ok' : band === 'moderate' ? 'warn' : 'bad', text: t('sppbBand_' + band) };
    }
    return null;
  }

  function interpHtml(x) {
    return x ? '<span class="interp ' + x.tone + '">' + esc(x.text) + '</span>' : '';
  }

  // Section heading without its "1. " number, e.g. 'secStrength' -> 'Grip strength'.
  function sectionName(key) { return t(key).replace(/^\d\.\s*/, '').replace(' *', ''); }

  var RX_RESULTS =['at_risk', 'possible', 'low_strength_only', 'low_mass_only', 'sarcopenia', 'severe'];

  // Exercise and nutrition guidance (AWGS 2025 / ICFSR), with protein grams when weight is known.
  function prescription(age, weightKg) {
    var grams = AWGS.proteinGrams(age, weightKg);
    var protein = (age !== null && age >= 65 ? t('protein65') : t('protein64')) +
      (grams ? ' · ' + t('proteinFor').replace('{w}', weightKg).replace('{g}', grams.min + (grams.max ? '–' + grams.max : '+')) : '');
    return '<details class="rx"><summary>' + esc(t('rxTitle')) + '</summary>' +
      '<p class="small muted">' + esc(t('rxIntro')) + '</p>' +
      '<dl class="rx-list">' + t('rx').map(function (row) {
        return '<dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd>';
      }).join('') + '<dt>' + esc(t('rxProtein')) + '</dt><dd>' + esc(protein) + '</dd></dl>' +
      '<h4>' + esc(t('rxSafetyTitle')) + '</h4><ul class="small">' + t('rxSafety').map(function (s) {
        return '<li>' + esc(s) + '</li>';
      }).join('') + '</ul></details>';
  }

  function resultPanel(a, r, result, age) {
    var screenDetail = [];
    if (r.sarcF !== null) screenDetail.push('SARC-F ' + r.sarcF);
    if (r.sarcCalF !== null) screenDetail.push('SARC-CalF ' + r.sarcCalF);
    if (r.fingerRingGap !== null) screenDetail.push(t('fingerRingShort') + ' ' + (r.fingerRingGap ? '+' : '−'));
    var massDetail = [];
    if (a.asm_method) massDetail.push(a.asm_method);
    if (r.asmi !== null) massDetail.push('ASMI ' + r.asmi.toFixed(2));
    if (r.asmBmi !== null) massDetail.push('ASM/BMI ' + r.asmBmi.toFixed(2));
    var bandText = r.band === '65+' ? t('ageBand65') : r.band === '50-64' ? t('ageBand50') : '';
    return '<div class="muted small">' + esc(t('liveResult')) + (bandText ? ' · ' + esc(bandText) : '') + '</div>' +
      '<div class="result-title ' + tone(result) + '">' + esc(t('results')[result] || result) + '</div>' +
      '<ul class="flag-list">' +
        flagRow(t('flagScreen'), r.caseFinding, screenDetail.join(' · '), [t('positive'), t('negative')]) +
        flagRow(t('flagGrip'), r.lowStrength, a.grip_kg !== null && a.grip_kg !== undefined ? a.grip_kg + ' ' + t('kg') : '') +
        flagRow(t('flagMass'), r.lowMass, massDetail.join(' · ')) +
        flagRow(t('flagPerf'), r.lowPerformance) +
      '</ul>' +
      '<h3 style="margin-top:14px">' + esc(t('recommendation')) + '</h3>' +
      '<p class="small" style="margin:0">' + esc(t('advice')[result] || '') + '</p>' +
      (RX_RESULTS.indexOf(result) !== -1 ? prescription(age, a.weight_kg) : '') +
      '<p class="muted small" style="margin:12px 0 0">' + esc(t('disclaimer')) + '</p>';
  }

  // New assessment for a patient, or (admins) a saved one opened for editing.
  async function viewAssessForm(seq, patientId, editId) {
    showLoading();
    var saved = null;
    if (editId) {
      var found = await sb.from('assessments').select('*').eq('id', editId).maybeSingle();
      if (stale(seq)) return;
      if (found.error) throw found.error;
      saved = found.data;
      if (!saved) return showError(t('notFound'));
      patientId = saved.patient_id;
    }
    var results = await Promise.all([
      sb.from('patients').select('*').eq('id', patientId).maybeSingle(),
      sb.from('assessments').select('height_cm').eq('patient_id', patientId)
        .not('height_cm', 'is', null).order('assessed_on', { ascending: false }).limit(1),
      sb.from('assessments').select('id').eq('patient_id', patientId).limit(1)
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    var p = results[0].data;
    if (!p) return showError(t('notFound'));
    var backHref = saved ? '#/assessment/' + esc(saved.id) : '#/patient/' + esc(p.id);
    var back = '<a class="back-link" href="' + backHref + '">← ' + esc(saved ? t('assessment') : p.code) + '</a>';

    // AWGS 2025 cut-offs depend on age, so a birth date is required.
    if (patientAge(p) === null) {
      main.innerHTML = back + '<div class="card stack"><p>' + esc(t('needBirthDate')) + '</p>' +
        '<a class="btn" href="#/patient/' + esc(p.id) + '/edit">' + esc(t('addBirthDate')) + '</a></div>';
      return;
    }

    var lastHeight = results[1].data && results[1].data[0] ? results[1].data[0].height_cm : null;
    var defaultVisit = results[2].data && results[2].data.length ? 'reassessment' : 'initial';
    var sex = p.sex, ageNow = patientAge(p), c = cutoffsFor(ageNow), S = AWGS.SCREEN;
    var items = t('sarcFItems');
    var lt = function (v) { return t('cutoff') + ' < ' + v; };

    main.innerHTML = back +
      '<h1>' + esc(saved ? t('editAssessment') : t('newAssessment')) + ' · ' + esc(p.code) + '</h1>' +
      '<p class="muted small">' + esc(sexLabel(sex)) + ' · ' + ageNow + ' ' + esc(t('years')) + ' · ' +
        esc(ageNow >= 65 ? t('ageBand65') : ageNow >= 50 ? t('ageBand50') : t('under50')) + '</p>' +
      '<div><form id="assess-form" novalidate>' +
        '<div class="card"><div class="form-grid">' +
          '<div class="field"><label for="f-date">' + esc(t('assessedOn')) + '</label>' +
            '<input id="f-date" name="assessed_on" type="date" required max="' + today() + '" value="' + today() + '"></div>' +
          '<div class="field"><span class="label">' + esc(t('visitType')) + '</span>' +
            '<div class="segctl" role="radiogroup" aria-label="' + esc(t('visitType')) + '">' +
            ['initial', 'reassessment'].map(function (v) {
              return '<label><input type="radio" name="visit_type" value="' + v + '"' + (v === defaultVisit ? ' checked' : '') + '><span>' + esc(t('visit_' + v)) + '</span></label>';
            }).join('') + '</div></div>' +
        '</div></div>' +

        '<div class="card numbered" id="card-screen"><fieldset><legend>' + esc(t('secCaseFinding')) + '</legend>' +
          '<div class="sarcf-head"><h3>' + esc(t('sarcF')) + '</h3><span id="sarcf-total"></span></div>' +
          unableField('sarcf') + '<fieldset id="body-sarcf">' +
          // One row per item: name + question on the left, a joined 0/1/2 control on the right.
          '<ol class="sarcf-list">' + AWGS.SARC_F_ITEMS.map(function (k, i) {
            return '<li class="sarcf-row">' +
              '<div class="sarcf-text"><span class="sarcf-name">' + esc(items[i].n) + '</span>' +
                '<span class="sarcf-q">' + esc(items[i].q) + '</span></div>' +
              '<div class="segctl" role="radiogroup" aria-label="' + esc(items[i].n) + '">' +
              items[i].s.map(function (label, score) {
                return '<label title="' + esc(score + ' = ' + items[i].o[score]) + '"><input type="radio" name="' + k + '" value="' + score + '">' +
                  '<span><b>' + score + '</b> ' + esc(label) + '</span></label>';
              }).join('') + '</div></li>';
          }).join('') + '</ol></fieldset>' +
        '</fieldset></div>' +

        '<div class="card numbered"><fieldset><legend>' + esc(t('secStrength')) + '</legend>' +
          unableField('grip') +
          '<fieldset id="body-grip"><div class="form-grid">' +
            numberField('grip_right_kg', t('gripRight'), { min: 0, max: 100 }) +
            numberField('grip_left_kg', t('gripLeft'), { min: 0, max: 100 }) +
          '</div><p id="grip-out" class="test-out"></p></fieldset></fieldset></div>' +

        '<div class="card numbered" id="card-mass"><fieldset><legend>' + esc(t('secMass')) + ' <span id="mass-optional" class="muted" hidden>(' + esc(t('optional')) + ')</span></legend>' +
          '<label class="check" id="inbody-toggle" hidden><input type="checkbox" name="do_inbody"> ' + esc(t('doInbody')) + '</label>' +
          unableField('inbody') +
          '<fieldset id="body-inbody">' +
          '<div class="form-grid">' +
            numberField('height_cm', t('height'), { min: 80, max: 250, value: lastHeight }) +
            numberField('weight_kg', t('weight'), { min: 10, max: 300 }) +
            numberField('bmi', t('bmiInput'), { min: 5, max: 80 }) +
            numberField('smm_kg', t('smm'), { min: 1, max: 100 }) +
            numberField('fat_mass_kg', t('fatMass'), { min: 0, max: 200 }) +
          '</div>' +
          '<h3 style="margin-top:14px">' + esc(t('segLean')) + '</h3>' +
          '<div class="form-grid">' +
            SEGMENTS.map(function (s) { return numberField(s[0], t(s[1]), { step: '0.01', min: 0, max: s[2] }); }).join('') +
          '</div>' +
          '<p id="mass-out" class="test-out"></p>' +
          '<h3 style="margin-top:14px">' + esc(t('bodyBalance')) + '</h3>' +
          '<div class="form-stack">' +
            BALANCE_FIELDS.map(function (b) {
              return '<div class="field"><label for="f-' + b[0] + '">' + esc(t(b[1])) + '</label>' +
                '<select id="f-' + b[0] + '" name="' + b[0] + '"><option value="">' + esc(t('choose')) + '</option>' +
                BALANCE_LEVELS.map(function (lv) { return '<option value="' + lv + '">' + esc(t('balance_' + lv)) + '</option>'; }).join('') +
                '</select></div>';
            }).join('') +
          '</div>' +
          '</fieldset>' +
        '</fieldset></div>' +

        '<div class="card numbered" id="card-perf"><fieldset><legend>' + esc(t('secPerformance')) + '</legend>' +
          '<div class="test-block"><h3>' + esc(t('sppb')) + '</h3>' +
            unableField('sppb') + '<fieldset id="body-sppb">' +
            '<div class="sppb-part"><div class="sppb-title">1. ' + esc(t('sppbBalance')) + ' <span id="sppb-balance" class="muted small"></span></div>' +
              '<div class="form-grid">' +
                ['sppb_side_by_side', 'sppb_semi_tandem'].map(function (k) {
                  return '<div class="field"><label for="f-' + k + '">' + esc(t(k === 'sppb_side_by_side' ? 'sppbSide' : 'sppbSemi')) + '</label>' +
                    '<select id="f-' + k + '" name="' + k + '"><option value="">' + esc(t('choose')) + '</option>' +
                    '<option value="1">' + esc(t('held10')) + '</option><option value="0">' + esc(t('notHeld10')) + '</option></select></div>';
                }).join('') +
                numberField('sppb_tandem_s', t('sppbTandem'), { step: '0.01', min: 0, max: 10 }) +
              '</div><p id="balance-note" class="small muted" style="margin:6px 0 0"></p></div>' +
            '<div class="sppb-part"><div class="sppb-title">2. ' + esc(t('sppbGait')) + ' <span id="sppb-gait" class="muted small"></span></div>' +
              '<div class="form-grid">' + numberField('sppb_gait_s', t('timeSec'), { step: '0.01', min: 0, max: 120 }) +
                '<label class="check"><input type="checkbox" name="sppb_gait_unable"> ' + esc(t('unable')) + '</label></div></div>' +
            '<div class="sppb-part"><div class="sppb-title">3. ' + esc(t('sppbChair')) + ' <span id="sppb-chair" class="muted small"></span></div>' +
              '<div class="form-grid">' + numberField('sppb_chair_s', t('timeSec'), { step: '0.01', min: 0, max: 300 }) +
                '<label class="check"><input type="checkbox" name="sppb_chair_unable"> ' + esc(t('unable')) + '</label></div></div>' +
            '<p id="sppb-out" class="test-out"></p></fieldset>' +
          '</div>' +
          '<div class="test-block">' +
            '<h3>' + esc(t('sixmwt').replace(', m', '')) + ' <span class="muted">(' + esc(t('optional')) + ')</span></h3>' +
            unableField('sixmwt') +
            '<fieldset id="body-sixmwt">' + numberField('sixmwt_m', t('sixmwtDistance'), { step: '1', min: 0, max: 1500 }) + '</fieldset>' +
          '</div>' +
        '</fieldset></div>' +

        '<div class="card"><div class="field"><label for="f-notes">' + esc(t('notes')) + '</label>' +
          '<textarea id="f-notes" name="notes" maxlength="2000"></textarea></div>' +
          '<p id="form-error" class="error small" hidden></p>' +
          '<div class="form-actions"><button class="btn" type="submit">' + esc(t('save')) + '</button>' +
          '<a class="btn btn-ghost" href="' + backHref + '">' + esc(t('cancel')) + '</a></div></div>' +
      '</form>' +
      '</div>';

    var form = document.getElementById('assess-form');

    // BMI follows weight and height until the user types their own (e.g. the InBody printout).
    var bmiTyped = false;
    form.bmi.addEventListener('input', function () { bmiTyped = form.bmi.value !== ''; });
    if (saved) {
      fillAssessment(form, saved);
      bmiTyped = saved.bmi !== null && saved.bmi !== undefined;
    }

    function update() {
      // Reassessment: no SARC-F, InBody optional.
      var reassess = (form.querySelector('input[name="visit_type"]:checked') || {}).value === 'reassessment';
      document.getElementById('card-screen').hidden = reassess;
      document.getElementById('mass-optional').hidden = !reassess;
      // Reassessment: SPPB comes before InBody, and InBody stays folded until ticked.
      var massCard = document.getElementById('card-mass'), perfCard = document.getElementById('card-perf');
      var massFirst = massCard.compareDocumentPosition(perfCard) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (reassess && massFirst) perfCard.after(massCard);
      if (!reassess && !massFirst) perfCard.before(massCard);
      document.getElementById('inbody-toggle').hidden = !reassess || form.inbody_unable.checked;
      // Fold a test that cannot be assessed; disabling it keeps half-typed values from blocking the save.
      UNABLE_TESTS.forEach(function (u) {
        var unable = isUnable(form, u.key);
        var body = document.getElementById('body-' + u.key);
        body.hidden = unable || (u.key === 'inbody' && reassess && !form.do_inbody.checked);
        body.disabled = body.hidden || (u.key === 'sarcf' && reassess);
        document.getElementById('reason-' + u.key).hidden = !unable;
        form[u.key + '_unable_reason'].disabled = !unable;
      });
      if (!bmiTyped) {
        var calc = AWGS.bmi(form.weight_kg.value, form.height_cm.value);
        form.bmi.value = calc === null ? '' : calc;
      }
      var a = readAssessment(form);
      var age = patientAge(p, a.assessed_on);
      // Screening values only older records have still count when one is edited.
      var r = AWGS.evaluate(sex, age, saved ? Object.assign({ calf_cm: saved.calf_cm, finger_ring_gap: saved.finger_ring_gap,
        chair_stand_s: saved.chair_stand_s, gait_speed_ms: saved.gait_speed_ms }, a) : a);
      var totalEl = document.getElementById('sarcf-total');
      totalEl.className = r.sarcF === null ? '' : 'badge ' + (r.sarcF >= AWGS.SCREEN.sarcF ? 'bad' : 'ok');
      totalEl.textContent = r.sarcF === null ? ''
        : r.sarcF + ' / 10 · ' + (r.sarcF >= AWGS.SCREEN.sarcF ? t('sarcfPositive') : t('sarcfNegative'));
      var massOut = [];
      if (a.asm_kg !== null) massOut.push('ASM ' + a.asm_kg.toFixed(2) + ' ' + t('kg'));
      if (r.asmi !== null) massOut.push('ASMI ' + r.asmi.toFixed(2));
      if (r.asmBmi !== null) massOut.push('ASM/BMI ' + r.asmBmi.toFixed(2));
      // Values only: the form does not interpret muscle mass.
      document.getElementById('mass-out').innerHTML = massOut.length
        ? '<strong>' + esc(t('derived')) + ':</strong> ' + esc(massOut.join(' · '))
        : '';

      // Live interpretation under each test
      document.getElementById('grip-out').innerHTML = a.grip_kg === null ? ''
        : '<strong>' + esc(t('gripBest')) + ' ' + a.grip_kg + ' ' + esc(t('kg')) + '</strong> ' + interpHtml(interpret('grip', a, r, age, sex));
      var sp = AWGS.sppbScore(a);
      form.sppb_semi_tandem.disabled = form.sppb_side_by_side.value !== '1';
      form.sppb_tandem_s.disabled = form.sppb_semi_tandem.disabled || form.sppb_semi_tandem.value !== '1';
      // Say why a balance position is locked: one not held for 10 s ends the balance test.
      var side = form.sppb_side_by_side.value, semi = form.sppb_semi_tandem.value;
      document.getElementById('balance-note').textContent =
        side === '' ? t('balanceStartSide')
        : side === '0' ? t('balanceEndSide')
        : semi === '' ? t('balanceNeedSemi')
        : semi === '0' ? t('balanceEndSemi') : '';
      form.sppb_gait_s.disabled = form.sppb_gait_unable.checked;
      form.sppb_chair_s.disabled = form.sppb_chair_unable.checked;
      ['balance', 'gait', 'chair'].forEach(function (k) {
        document.getElementById('sppb-' + k).textContent = sp[k] === null ? '' : sp[k] + ' / 4';
      });
      document.getElementById('sppb-out').innerHTML = sp.total === null
        ? (sp.balance !== null || sp.gait !== null || sp.chair !== null ? '<span class="muted">' + esc(t('sppbIncomplete')) + '</span>' : '')
        : '<strong>SPPB ' + sp.total + ' / 12</strong> ' + interpHtml(interpret('sppb', a, r, age, sex));

      return { a: a, r: r };
    }
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    update();

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var errEl = document.getElementById('form-error');
      if (!form.checkValidity()) {
        form.reportValidity();
        return;
      }
      var cur = update();
      // Required outcome measures: grip, SPPB and InBody BIA (6MWT is optional).
      // A test marked "unable to assess" needs only its reason.
      var a0 = cur.a, missing = [];
      var needBia = a0.visit_type === 'initial' && !form.inbody_unable.checked;
      UNABLE_TESTS.forEach(function (u) {
        if (isUnable(form, u.key) && !a0[u.key + '_unable_reason']) missing.push(t('unableReason') + ' (' + u.label + ')');
      });
      if (a0.height_cm === null && needBia) missing.push(t('height'));
      if (a0.grip_kg === null && !form.grip_unable.checked) missing.push(t('grip'));
      if (a0.sppb === null && !form.sppb_unable.checked) missing.push(t('sppb'));
      var biaMissing = ['weight_kg', 'bmi', 'smm_kg', 'fat_mass_kg'].concat(SEGMENTS.map(function (s) { return s[0]; }))
        .some(function (k) { return a0[k] === null; }) || BALANCE_FIELDS.some(function (b) { return !a0[b[0]]; });
      if (biaMissing && needBia) missing.push(t('biaShort'));  // InBody optional on reassessment
      if (missing.length) {
        errEl.textContent = t('requiredMissing') + ' ' + missing.join(', ');
        errEl.hidden = false;
        errEl.scrollIntoView({ block: 'center' });
        return;
      }
      errEl.hidden = true;
      var payload = Object.assign({}, cur.a, { patient_id: p.id, result: cur.r.result, criteria: 'AWGS2025' });
      if (payload.asm_method && payload.asmi === null) payload.asmi = cur.r.asmi;  // keep the derived ASMI
      var btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = t('saving');
      var res = saved
        ? await sb.from('assessments').update(payload).eq('id', saved.id).select('id').single()
        : await sb.from('assessments').insert(payload).select('id').single();
      if (res.error) {
        btn.disabled = false;
        btn.textContent = t('save');
        errEl.textContent = t('errorPrefix') + res.error.message;
        errEl.hidden = false;
        return;
      }
      go('#/assessment/' + res.data.id);
    });
  }

  async function viewAssessment(seq, id) {
    showLoading();
    var res = await sb.from('assessments')
      .select('*, patient:patients(id, code, display_name, first_name, last_name, sex, birth_date, age_years, age_recorded_on, created_at)')
      .eq('id', id).maybeSingle();
    if (stale(seq)) return;
    if (res.error) throw res.error;
    var a = res.data;
    if (!a) return showError(t('notFound'));
    var p = a.patient, sex = p.sex, S = AWGS.SCREEN;
    var age = patientAge(p, a.assessed_on);
    var r = AWGS.evaluate(sex, age, a);
    var c = AWGS.CUTOFFS[r.band] || null;

    // words: [true label, false label]; defaults to low/normal.
    function row(label, value, cutoff, state, words) {
      words = words || [t('low'), t('normal')];
      var cls = state === null || state === undefined ? '' : state ? 'flag-low' : 'flag-ok';
      var text = state === null || state === undefined ? '' : state ? words[0] : words[1];
      return '<tr><td>' + esc(label) + '</td><td class="num">' + dash(value) + '</td>' +
        '<td class="muted small">' + esc(cutoff || '') + '</td><td class="' + cls + '">' + esc(text) + '</td></tr>';
    }
    function group(title) { return '<tr class="group"><th colspan="4">' + esc(title) + '</th></tr>'; }
    function unableRow(key) {
      var why = a[key + '_unable_reason'];
      return why ? '<tr class="sub"><td colspan="4"><strong>' + esc(t('unableAssess')) + '</strong>: ' + esc(why) + '</td></tr>' : '';
    }
    function interpRow(x) { return x ? '<tr class="sub"><td colspan="4">' + interpHtml(x) + '</td></tr>' : ''; }
    var sp = AWGS.sppbScore(a);
    var pn = [t('positive'), t('negative')];
    var m = a.asm_method;

    main.innerHTML =
      '<a class="back-link no-print" href="#/patient/' + esc(p.id) + '">← ' + esc(p.code) + '</a>' +
      '<div class="page-head"><div><h1>' + esc(t('assessment')) + ' · ' + esc(p.code) + (shortName(p) ? ' · ' + esc(shortName(p)) : '') + '</h1>' +
        '<div class="muted small">' + esc(t('visit_' + (a.visit_type || 'initial'))) + ' · ' + fmtDate(a.assessed_on) + ' · ' + esc(sexLabel(sex)) + (age !== null ? ' · ' + age + ' ' + esc(t('years')) : '') + '</div></div>' +
        '<div class="actions no-print"><button id="print-btn" class="btn btn-ghost" type="button">' + esc(t('print')) + '</button>' +
        (isAdmin() ? '<a class="btn btn-ghost" href="#/assessment/' + esc(a.id) + '/edit">' + esc(t('edit')) + '</a>' : '') +
        '<button id="delete-assessment" class="btn btn-danger" type="button">' + esc(t('del')) + '</button></div></div>' +
      (a.criteria === 'AWGS2019' ? '<p class="notice small">' + esc(t('criteria2019Note')) + '</p>' : '') +
      '<div class="assess-layout"><div>' +
        '<div class="card"><div class="table-wrap"><table class="report"><tbody>' +
          row(t('height'), a.height_cm) +
          group(sectionName('secCaseFinding')) +
          row('SARC-F', r.sarcF === null ? null : r.sarcF + ' / 10', '≥ ' + S.sarcF, r.sarcF === null ? null : r.sarcF >= S.sarcF, pn) +
          unableRow('sarcf') +
          (r.lowCalf !== null ? row(t('calf'), a.calf_cm, '< ' + S.calf[sex], r.lowCalf, pn) : '') +  // older records only
          (r.sarcCalF !== null ? row('SARC-CalF', r.sarcCalF, '≥ ' + S.sarcCalF, r.sarcCalF >= S.sarcCalF, pn) : '') +
          (r.fingerRingGap !== null ? row(t('fingerRing'), r.fingerRingGap ? t('fingerRingGap') : t('fingerRingNoGap'), '', r.fingerRingGap, pn) : '') +
          group(sectionName('secStrength')) +
          (a.grip_right_kg !== null && a.grip_right_kg !== undefined ? row(t('gripRight'), a.grip_right_kg) : '') +
          (a.grip_left_kg !== null && a.grip_left_kg !== undefined ? row(t('gripLeft'), a.grip_left_kg) : '') +
          row(t('gripBest'), a.grip_kg, c ? '< ' + c.grip[sex] : '', r.lowStrength) +
          interpRow(interpret('grip', a, r, age, sex)) + unableRow('grip') +
          group(sectionName('secMass')) + unableRow('inbody') +
          row(t('weight'), a.weight_kg) +
          row(t('bmiInput'), a.bmi !== null && a.bmi !== undefined ? a.bmi : AWGS.bmi(a.weight_kg, a.height_cm)) +
          row(t('smm'), a.smm_kg) +
          row(t('fatMass'), a.fat_mass_kg) +
          SEGMENTS.map(function (s) { return a[s[0]] === null || a[s[0]] === undefined ? '' : row(t('segLean') + ': ' + t(s[1]), a[s[0]]); }).join('') +
          (m ? row(t('asmMethod'), m) : '') +
          row(t('asmKg'), a.asm_kg) +
          row(t('asmi'), r.asmi === null ? null : r.asmi.toFixed(2), c && m ? '< ' + c.asmi[m][sex] : '', r.asmi === null || !c || !m ? null : r.asmi < c.asmi[m][sex]) +
          row('ASM/BMI', r.asmBmi === null ? null : r.asmBmi.toFixed(2), c && m ? '< ' + c.asmBmi[m][sex] : '', r.asmBmi === null || !c || !m ? null : r.asmBmi < c.asmBmi[m][sex]) +
          BALANCE_FIELDS.map(function (b) { return a[b[0]] ? row(t('bodyBalance') + ': ' + t(b[1]), t('balance_' + a[b[0]]), '', a[b[0]] !== 'balanced', ['⚠', '✓']) : ''; }).join('') +
          group(sectionName('secPerformance')) +
          (a.chair_stand_s !== null && a.chair_stand_s !== undefined ? row(t('chairStand'), a.chair_stand_s, c ? '≥ ' + c.chairStand : '', r.lowChairStand) + interpRow(interpret('sts', a, r, age, sex)) : '') +  // older records only
          (a.gait_speed_ms !== null && a.gait_speed_ms !== undefined ? row(t('gaitSpeed'), a.gait_speed_ms, c ? '< ' + c.gaitSpeed.toFixed(1) : '', r.lowGaitSpeed) + interpRow(interpret('gait', a, r, age, sex)) : '') +
          row(t('sppb'), a.sppb === null || a.sppb === undefined ? null : a.sppb + ' / 12', c && c.sppb !== null ? '≤ ' + c.sppb : '', r.lowSppb) +
          (sp.total !== null ? '<tr class="sub"><td colspan="4" class="small muted">' +
            esc(t('sppbBalance')) + ' ' + sp.balance + '/4 · ' + esc(t('sppbGaitShort')) + ' ' + sp.gait + '/4 · ' +
            esc(t('sppbChairShort')) + ' ' + sp.chair + '/4</td></tr>' : '') +
          interpRow(interpret('sppb', a, r, age, sex)) + unableRow('sppb') +
          (a.sixmwt_m !== null && a.sixmwt_m !== undefined ? row(t('sixmwt'), a.sixmwt_m) : a.sixmwt_unable_reason ? row(t('sixmwt'), null) + unableRow('sixmwt') : '') +
        '</tbody></table></div></div>' +
        (a.notes ? '<div class="card"><h3>' + esc(t('notes')) + '</h3><p style="margin:0;white-space:pre-wrap">' + esc(a.notes) + '</p></div>' : '') +
      '</div><aside class="card result-panel">' + resultPanel(a, r, a.result, age) + '</aside></div>';

    document.getElementById('print-btn').addEventListener('click', function () { window.print(); });
    document.getElementById('delete-assessment').addEventListener('click', async function () {
      if (!confirm(t('confirmDeleteAssessment'))) return;
      var del = await sb.from('assessments').delete().eq('id', a.id);
      if (del.error) return showError(del.error);
      go('#/patient/' + p.id);
    });
  }

  // Views: admin summary -----------------------------------------------------

  function adminTabs(active) {
    var tab = function (key, href, label) {
      return '<a class="tab" href="' + href + '"' + (key === active ? ' aria-current="page"' : '') + '>' + label + '</a>';
    };
    return '<h1>' + esc(t('adminNav')) + '</h1><nav class="tabs" aria-label="' + esc(t('adminNav')) + '">' +
      tab('summary', '#/admin', esc(t('tabSummary'))) +
      tab('staff', '#/admin/staff', esc(t('staffNav')) + (pendingCount ? ' <span class="count">' + pendingCount + '</span>' : '')) +
      tab('physicians', '#/admin/physicians', esc(t('physiciansNav'))) +
      '</nav>';
  }

  // Order of results in the breakdown: most serious first.
  var RESULT_ORDER = ['sarcopenia', 'possible', 'low_strength_only', 'low_mass_only', 'at_risk',
    'needs_assessment', 'no_sarcopenia', 'case_negative', 'incomplete', 'not_applicable', 'severe'];

  function downloadCsv(filename, header, rows) {
    var cell = function (v) {
      var s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var text = '﻿' + [header].concat(rows).map(function (r) { return r.map(cell).join(','); }).join('\r\n');
    var url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function viewAdminSummary(seq) {
    showLoading();
    var results = await Promise.all([
      sb.from('patients').select('*'),
      sb.from('assessments').select('*'),
      loadPhysicians(),
      sb.from('staff').select('user_id, status')
    ]);
    if (stale(seq)) return;
    [0, 1, 3].forEach(function (i) { if (results[i].error) throw results[i].error; });
    var patients = results[0].data, assessments = results[1].data, docs = results[2];
    pendingCount = results[3].data.filter(function (s) { return s.status === 'pending'; }).length;
    updateHeader();

    var byPatient = {};
    assessments.forEach(function (a) { (byPatient[a.patient_id] = byPatient[a.patient_id] || []).push(a); });
    patients.forEach(function (p) {
      p.history = (byPatient[p.id] || []).sort(latestFirst);
      p.latest = p.history[0] || null;
      p.doctor = physicianName(docs, p) || t('noPhysician');
    });
    var assessed = patients.filter(function (p) { return p.latest; });
    var now = today();

    // Latest result per patient
    var dist = {};
    assessed.forEach(function (p) { dist[p.latest.result] = (dist[p.latest.result] || 0) + 1; });
    var distRows = RESULT_ORDER.filter(function (r) { return dist[r]; });
    var distMax = Math.max.apply(null, [1].concat(distRows.map(function (r) { return dist[r]; })));

    // Assessments per month, last 12 months
    var months = [];
    var d0 = new Date(now + 'T00:00:00');
    for (var i = 11; i >= 0; i--) {
      var d = new Date(d0.getFullYear(), d0.getMonth() - i, 1);
      months.push({ key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), date: d, n: 0 });
    }
    assessments.forEach(function (a) {
      var m = months.filter(function (x) { return x.key === a.assessed_on.slice(0, 7); })[0];
      if (m) m.n++;
    });
    var monthMax = Math.max.apply(null, [1].concat(months.map(function (m) { return m.n; })));

    var tile = function (value, label, cls) {
      return '<div class="tile' + (cls ? ' ' + cls : '') + '"><div class="tile-num">' + value + '</div><div class="tile-label">' + esc(label) + '</div></div>';
    };
    var monthLabel = function (m) {
      return m.date.toLocaleDateString(I18N.lang === 'th' ? 'th-TH' : 'en-GB', { month: 'short' });
    };

    main.innerHTML = adminTabs('summary') +
      '<div class="tiles">' + tile(patients.length, t('sumPatients')) + '</div>' +

      '<div class="charts">' +
        '<div class="card"><h2>' + esc(t('sumLatestResult')) + '</h2>' +
          '<p class="muted small" style="margin:-4px 0 10px">' + esc(t('sumLatestHint').replace('{n}', assessed.length)) + '</p>' +
          (distRows.length ? '<ul class="hbars">' + distRows.map(function (r) {
            var pct = Math.round(dist[r] / assessed.length * 100);
            return '<li title="' + esc(t('results')[r] + ': ' + dist[r] + ' (' + pct + '%)') + '">' +
              '<span class="hbar-label">' + esc(t('results')[r]) + '</span>' +
              '<span class="hbar-track"><span class="hbar-fill ' + tone(r) + '" style="width:' + Math.max(2, dist[r] / distMax * 100) + '%"></span></span>' +
              '<span class="hbar-value">' + dist[r] + ' <span class="muted">(' + pct + '%)</span></span></li>';
          }).join('') + '</ul>' : '<p class="muted">' + esc(t('noAssessments')) + '</p>') +
        '</div>' +
        '<div class="card"><h2>' + esc(t('sumPerMonth')) + '</h2>' +
          '<p class="muted small" style="margin:-4px 0 10px">' + esc(t('sumPerMonthHint')) + '</p>' +
          '<div class="vbars" role="img" aria-label="' + esc(months.map(function (m) { return monthLabel(m) + ' ' + m.n; }).join(', ')) + '">' +
          months.map(function (m) {
            return '<div class="vbar" title="' + esc(monthLabel(m) + ' ' + m.date.getFullYear() + ': ' + m.n) + '">' +
              '<span class="vbar-value">' + (m.n || '') + '</span>' +
              '<span class="vbar-col"><span class="vbar-fill" style="height:' + (m.n ? Math.max(4, m.n / monthMax * 100) : 0) + '%"></span></span>' +
              '<span class="vbar-label">' + esc(monthLabel(m)) + '</span></div>';
          }).join('') + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="card"><h2>' + esc(t('sumExport')) + '</h2>' +
        '<p class="muted small" style="margin:0 0 10px">' + esc(t('sumExportHint')) + '</p>' +
        '<div class="form-actions">' +
          '<button id="export-patients" class="btn" type="button">' + esc(t('exportPatients')) + '</button>' +
          '<button id="export-assessments" class="btn btn-ghost" type="button">' + esc(t('exportAssessments')) + '</button>' +
        '</div></div>';

    var patientCols = function (p) {
      return [p.code, p.first_name, p.last_name, patientAge(p), sexLabel(p.sex), p.doctor, nationalityLabel(p.nationality), careLabel(p.care_setting), p.diagnosis];
    };
    var patientHead = ['HN', t('firstName'), t('lastName'), t('age'), t('sex'), t('physician'), t('nationality'), t('careSetting'), t('diagnosis')];

    document.getElementById('export-patients').addEventListener('click', function () {
      downloadCsv('sarcopenia-patients-' + now + '.csv',
        patientHead.concat([t('lastAssessment'), t('liveResult'), t('sumTimesAssessed')]),
        patients.map(function (p) {
          return patientCols(p).concat([p.latest ? p.latest.assessed_on : '', p.latest ? t('results')[p.latest.result] : '', p.history.length]);
        }));
    });
    document.getElementById('export-assessments').addEventListener('click', function () {
      var fields = ['weight_kg', 'height_cm', 'calf_cm', 'finger_ring_gap', 'grip_right_kg', 'grip_left_kg', 'grip_kg',
        'bmi', 'smm_kg', 'fat_mass_kg', 'lean_right_arm_kg', 'lean_left_arm_kg', 'lean_trunk_kg', 'lean_right_leg_kg', 'lean_left_leg_kg',
        'balance_upper', 'balance_lower', 'balance_upper_lower',
        'asm_method', 'asm_kg', 'asmi', 'chair_stand_s', 'gait_speed_ms',
        'sppb_side_by_side', 'sppb_semi_tandem', 'sppb_tandem_s', 'sppb_gait_s', 'sppb_gait_unable', 'sppb_chair_s', 'sppb_chair_unable', 'sppb', 'sixmwt_m']
        .concat(UNABLE_TESTS.map(function (u) { return u.key + '_unable_reason'; }));
      var rows = [];
      patients.forEach(function (p) {
        p.history.slice().reverse().forEach(function (a) {
          rows.push(patientCols(p).concat([a.assessed_on, t('visit_' + (a.visit_type || 'initial')), patientAge(p, a.assessed_on), AWGS.sarcFTotal(a)],
            fields.map(function (f) { return a[f]; }), [a.criteria, t('results')[a.result] || a.result]));
        });
      });
      downloadCsv('sarcopenia-assessments-' + now + '.csv',
        patientHead.concat([t('assessedOn'), t('visitType'), t('sumAgeAtAssessment'), 'SARC-F'], fields, ['criteria', t('liveResult')]), rows);
    });
  }

  // Views: staff admin -------------------------------------------------------

  var staffFilter = null;  // remembered between re-renders; null = pick a sensible default

  function statusBadge(status) {
    var cls = status === 'approved' ? 'ok' : status === 'pending' ? 'warn' : 'bad';
    return '<span class="badge ' + cls + '">' + esc(t('statuses')[status] || status) + '</span>';
  }

  async function viewStaff(seq) {
    showLoading();
    var res = await sb.from('staff').select('*').order('created_at', { ascending: false });
    if (stale(seq)) return;
    if (res.error) throw res.error;
    var all = res.data;
    var counts = { pending: 0, approved: 0, suspended: 0, rejected: 0 };
    all.forEach(function (s) { counts[s.status]++; });
    pendingCount = counts.pending;
    updateHeader();
    if (!staffFilter) staffFilter = counts.pending ? 'pending' : 'approved';
    var query = '';

    var filters = ['pending', 'approved', 'suspended', 'rejected', 'all'];
    main.innerHTML =
      adminTabs('staff') +
      '<div class="card">' +
        '<div class="chips" role="tablist">' + filters.map(function (f) {
          var label = f === 'all' ? t('filterAll') : t('statuses')[f];
          var n = f === 'all' ? all.length : counts[f];
          return '<button type="button" class="chip" role="tab" data-filter="' + f + '" aria-selected="' + (f === staffFilter) + '">' +
            esc(label) + ' <span class="muted">' + n + '</span></button>';
        }).join('') + '</div>' +
        '<div class="toolbar">' +
          '<input id="staff-search" class="search" type="search" placeholder="' + esc(t('searchStaff')) + '" aria-label="' + esc(t('searchStaff')) + '">' +
          '<button id="approve-selected" class="btn btn-sm" type="button" hidden>' + esc(t('approveSelected')) + '</button>' +
        '</div>' +
        '<div class="table-wrap"><table class="staff-table"><thead id="staff-head"></thead><tbody id="staff-rows"></tbody></table></div>' +
      '</div>';

    var head = document.getElementById('staff-head');
    var rows = document.getElementById('staff-rows');
    var bulkBtn = document.getElementById('approve-selected');

    function actions(s) {
      var b = function (action, label, cls) {
        return '<button type="button" class="btn btn-sm ' + (cls || 'btn-ghost') + '" data-action="' + action + '" data-id="' + esc(s.user_id) + '">' + esc(label) + '</button>';
      };
      var rename = b('rename', t('editName'));
      if (s.user_id === me.user_id) return '<span class="muted small">(' + esc(t('you')) + ')</span>' + rename;
      if (s.status === 'pending') return b('approved', t('approve'), ' ') + b('rejected', t('reject'), 'btn-danger') + rename;
      if (s.status === 'approved') {
        return (s.role === 'admin' ? b('role-staff', t('removeAdmin')) : b('role-admin', t('makeAdmin'))) +
          rename + b('reset', t('resetPassword')) + b('suspended', t('suspend'), 'btn-danger');
      }
      return b('approved', t('reactivate')) + rename;
    }

    function paint() {
      var q = query.trim().toLowerCase();
      var list = all.filter(function (s) {
        return (staffFilter === 'all' || s.status === staffFilter) &&
          (!q || (s.display_name || '').toLowerCase().indexOf(q) !== -1 || (s.email || '').toLowerCase().indexOf(q) !== -1);
      });
      var selectable = staffFilter === 'pending' && list.length > 0;
      bulkBtn.hidden = !selectable;
      bulkBtn.disabled = true;
      head.innerHTML = '<tr>' +
        (selectable ? '<th style="width:36px"><input type="checkbox" id="select-all" aria-label="' + esc(t('selectAll')) + '" style="width:auto;min-height:0"></th>' : '') +
        '<th>' + esc(t('fullName')) + ' / ' + esc(t('email')) + '</th><th>' + esc(t('status')) + '</th>' +
        '<th class="hide-sm">' + esc(t('role')) + '</th><th class="hide-sm">' + esc(t('requestedAt')) + '</th><th></th></tr>';
      if (!list.length) {
        rows.innerHTML = '<tr><td colspan="6" class="muted center">' + esc(t('noStaff')) + '</td></tr>';
        return;
      }
      rows.innerHTML = list.map(function (s) {
        return '<tr>' +
          (selectable ? '<td><input type="checkbox" class="pick" value="' + esc(s.user_id) + '" aria-label="' + esc(s.email) + '" style="width:auto;min-height:0"></td>' : '') +
          '<td><div>' + dash(s.display_name) + '</div><div class="muted small">' + esc(s.email) + '</div></td>' +
          '<td>' + statusBadge(s.status) + '</td>' +
          '<td class="hide-sm">' + esc(t('roles')[s.role]) + '</td>' +
          '<td class="hide-sm nowrap">' + fmtDate((s.created_at || '').slice(0, 10)) + '</td>' +
          '<td class="cell-actions"><div class="row-actions">' + actions(s) + '</div></td></tr>';
      }).join('');
    }

    function picked() {
      return [].map.call(rows.querySelectorAll('.pick:checked'), function (c) { return c.value; });
    }

    async function setStatus(ids, status) {
      var r = await sb.rpc('admin_set_status', { targets: ids, new_status: status });
      if (r.error) return alert(t('errorPrefix') + r.error.message);
      render();
    }

    paint();

    main.querySelector('.chips').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-filter]');
      if (!chip) return;
      staffFilter = chip.dataset.filter;
      main.querySelectorAll('.chip').forEach(function (c) { c.setAttribute('aria-selected', String(c === chip)); });
      paint();
    });
    document.getElementById('staff-search').addEventListener('input', function (e) { query = e.target.value; paint(); });
    main.querySelector('.card').addEventListener('change', function (e) {
      if (e.target.id === 'select-all') {
        rows.querySelectorAll('.pick').forEach(function (c) { c.checked = e.target.checked; });
      }
      if (e.target.id === 'select-all' || e.target.classList.contains('pick')) bulkBtn.disabled = picked().length === 0;
    });
    bulkBtn.addEventListener('click', function () {
      var ids = picked();
      if (ids.length) { bulkBtn.disabled = true; setStatus(ids, 'approved'); }
    });

    rows.addEventListener('click', async function (e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var s = all.filter(function (x) { return x.user_id === btn.dataset.id; })[0];
      var name = s.display_name || s.email;
      var action = btn.dataset.action;
      var r;

      if (action === 'rename') {
        var newName = prompt(t('fullName'), s.display_name || '');
        if (newName === null || !newName.trim() || newName.trim() === s.display_name) return;
        r = await sb.rpc('admin_set_name', { target: s.user_id, new_name: newName.trim().slice(0, 80) });
        if (r.error) return alert(t('errorPrefix') + r.error.message);
        if (s.user_id === me.user_id) me.display_name = newName.trim().slice(0, 80);
        return render();
      }
      if (action === 'reset') {
        var pw = prompt(t('resetPasswordPrompt').replace('{name}', name));
        if (pw === null) return;
        r = await sb.rpc('admin_reset_password', { target: s.user_id, new_password: pw });
        if (r.error) return alert(t('errorPrefix') + r.error.message);
        return alert(t('resetPasswordDone'));
      }
      if (action !== 'approved' && !confirm(t('confirmAction').replace('{action}', btn.textContent).replace('{name}', name))) return;
      btn.disabled = true;
      if (action === 'role-admin' || action === 'role-staff') {
        r = await sb.rpc('admin_set_role', { target: s.user_id, new_role: action === 'role-admin' ? 'admin' : 'staff' });
        if (r.error) return alert(t('errorPrefix') + r.error.message);
        return render();
      }
      setStatus([s.user_id], action);
    });
  }

  // Boot ---------------------------------------------------------------------

  langBtn.addEventListener('click', function () {
    I18N.toggle();
    render();
  });
  signoutBtn.addEventListener('click', function () { sb.auth.signOut(); });
  window.addEventListener('hashchange', render);

  if (cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase) {
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    sb.auth.onAuthStateChange(function (event, s) {
      var before = session ? session.user.id : null;
      var after = s ? s.user.id : null;
      session = s;
      // Supabase also fires SIGNED_IN when a tab regains focus; only re-render when the
      // user actually changes so a half-filled form is not wiped.
      if (event === 'INITIAL_SESSION' || before !== after) {
        me = null;
        pendingCount = 0;
        render();
      } else {
        updateHeader();
      }
    });
  } else {
    render();
  }
})();
