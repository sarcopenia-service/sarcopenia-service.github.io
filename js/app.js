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
  var charts = [];

  var NUMERIC_FIELDS = ['weight_kg', 'height_cm', 'calf_cm', 'grip_kg', 'asm_kg', 'asmi', 'chair_stand_s', 'gait_speed_ms', 'sppb'];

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

  function sexLabel(sex) { return sex === 'M' ? t('male') : sex === 'F' ? t('female') : '–'; }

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

  function destroyCharts() {
    charts.forEach(function (c) { c.destroy(); });
    charts = [];
  }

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
    destroyCharts();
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
        .select('id, code, display_name, sex, birth_date, age_years, age_recorded_on, physician_id, physician_other, created_at, assessments(assessed_on, result, created_at)')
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
          '<td>' + dash(p.display_name) + '</td>' +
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
      loadPhysicians(),
      sb.from('patients').select('nationality')
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    if (id && !results[0].data) return showError(t('notFound'));
    var p = results[0].data || { code: '', first_name: '', last_name: '', sex: '', nationality: t('thai'), diagnosis: '', physician_id: null, physician_other: '' };
    var docs = results[1];
    var currentAge = id ? patientAge(p) : null;
    // Nationalities already used, offered as suggestions.
    var nationalities = [t('thai')];
    (results[2].data || []).forEach(function (r) {
      if (r.nationality && nationalities.indexOf(r.nationality) === -1) nationalities.push(r.nationality);
    });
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
          '<div class="field"><label for="f-nationality">' + esc(t('nationality')) + '</label>' +
            '<input id="f-nationality" name="nationality" list="nationality-list" maxlength="60" value="' + esc(p.nationality) + '">' +
            '<datalist id="nationality-list">' + nationalities.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist></div>' +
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
        nationality: form.nationality.value.trim() || null,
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
      '<div class="page-head"><h1>' + esc(p.code) + (p.display_name ? ' · ' + esc(p.display_name) : '') + '</h1>' +
        '<div class="actions">' +
          '<a class="btn" href="#/patient/' + esc(p.id) + '/assess">+ ' + esc(t('newAssessment')) + '</a>' +
          '<a class="btn btn-ghost" href="#/patient/' + esc(p.id) + '/edit">' + esc(t('edit')) + '</a>' +
          '<button id="delete-patient" class="btn btn-danger" type="button">' + esc(t('del')) + '</button>' +
        '</div></div>' +
      '<div class="card"><div class="info-grid">' +
        '<div><div class="k">' + esc(t('age')) + '</div><div class="v">' + (age === null ? '–' : age + ' ' + esc(t('years'))) + '</div></div>' +
        '<div><div class="k">' + esc(t('sex')) + '</div><div class="v">' + esc(sexLabel(p.sex)) + '</div></div>' +
        '<div><div class="k">' + esc(t('physician')) + '</div><div class="v">' + dash(physicianName(results[2], p)) + '</div></div>' +
        '<div><div class="k">' + esc(t('nationality')) + '</div><div class="v">' + dash(p.nationality) + '</div></div>' +
      '</div>' +
      (p.diagnosis ? '<div class="k small muted" style="margin-top:12px">' + esc(t('diagnosis')) + '</div>' +
        '<p style="margin:2px 0 0;white-space:pre-wrap">' + esc(p.diagnosis) + '</p>' : '') + '</div>' +
      '<div class="card"><h2>' + esc(t('assessments')) + '</h2>' +
        (list.length ? '<div class="table-wrap"><table><thead><tr>' +
          '<th>' + esc(t('assessedOn')) + '</th><th>' + esc(t('liveResult')) + '</th>' +
          '<th class="num">SARC-F</th><th class="num hide-sm">' + esc(t('calf')) + '</th>' +
          '<th class="num">' + esc(t('grip')) + '</th><th class="num hide-sm">' + esc(t('chairStand')) + '</th>' +
          '<th class="num hide-sm">' + esc(t('gaitSpeed')) + '</th></tr></thead><tbody>' +
          list.map(function (a) {
            return '<tr class="clickable" data-id="' + esc(a.id) + '">' +
              '<td class="nowrap"><a href="#/assessment/' + esc(a.id) + '">' + fmtDate(a.assessed_on) + '</a></td>' +
              '<td>' + badge(a.result) + '</td>' +
              '<td class="num">' + dash(AWGS.sarcFTotal(a)) + '</td>' +
              '<td class="num hide-sm">' + dash(a.calf_cm) + '</td>' +
              '<td class="num">' + dash(a.grip_kg) + '</td>' +
              '<td class="num hide-sm">' + dash(a.chair_stand_s) + '</td>' +
              '<td class="num hide-sm">' + dash(a.gait_speed_ms) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="muted">' + esc(t('noAssessments')) + '</p>') +
      '</div>' +
      '<div id="trend-card" class="card" hidden><h2>' + esc(t('trend')) + '</h2><div id="charts" class="charts"></div></div>';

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

    drawTrends(p, list.slice().reverse());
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

  function drawTrends(p, chronological) {
    if (typeof Chart === 'undefined') return;
    var sex = p.sex, c = cutoffsFor(patientAge(p));
    var metrics = [
      { key: 'grip_kg', label: t('grip'), cutoff: c.grip[sex] },
      { key: 'calf_cm', label: t('calf'), cutoff: AWGS.SCREEN.calf[sex] },
      { key: 'chair_stand_s', label: t('chairStand'), cutoff: c.chairStand },
      { key: 'gait_speed_ms', label: t('gaitSpeed'), cutoff: c.gaitSpeed },
      { key: 'sppb', label: t('sppb'), cutoff: c.sppb }
    ];
    var css = getComputedStyle(document.documentElement);
    var accent = css.getPropertyValue('--accent').trim();
    var bad = css.getPropertyValue('--bad').trim();
    var muted = css.getPropertyValue('--muted').trim();
    var grid = css.getPropertyValue('--border').trim();
    var box = document.getElementById('charts');
    var drawn = 0;

    metrics.forEach(function (m) {
      var pts = chronological.filter(function (a) { return a[m.key] !== null && a[m.key] !== undefined; });
      if (pts.length < 2) return;
      var wrap = document.createElement('div');
      wrap.innerHTML = '<h3>' + esc(m.label) + '</h3><div class="chart-box"><canvas></canvas></div>';
      box.appendChild(wrap);
      var labels = pts.map(function (a) { return fmtDate(a.assessed_on); });
      var datasets = [
        { label: m.label, data: pts.map(function (a) { return Number(a[m.key]); }),
          borderColor: accent, backgroundColor: accent, borderWidth: 2, pointRadius: 4, tension: 0 }
      ];
      if (m.cutoff !== null) {
        datasets.push({ label: t('cutoff'), data: pts.map(function () { return m.cutoff; }),
          borderColor: bad, borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0 });
      }
      charts.push(new Chart(wrap.querySelector('canvas'), {
        type: 'line',
        data: { labels: labels, datasets: datasets },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: { legend: { labels: { color: muted, boxWidth: 12 } } },
          scales: {
            x: { ticks: { color: muted }, grid: { color: grid } },
            y: { ticks: { color: muted }, grid: { color: grid } }
          }
        }
      }));
      drawn++;
    });
    if (drawn) document.getElementById('trend-card').hidden = false;
  }

  // Views: assessments -------------------------------------------------------

  function readAssessment(form) {
    var a = { assessed_on: form.assessed_on.value || today() };
    NUMERIC_FIELDS.forEach(function (k) {
      var v = form[k].value;
      a[k] = v === '' ? null : Number(v);
    });
    AWGS.SARC_F_ITEMS.forEach(function (k) {
      var checked = form.querySelector('input[name="' + k + '"]:checked');
      a[k] = checked ? Number(checked.value) : null;
    });
    a.finger_ring_gap = form.finger_ring_gap.value === '' ? null : form.finger_ring_gap.value === '1';
    a.asm_method = form.asm_method.value || null;
    if (!a.asm_method) { a.asm_kg = null; a.asmi = null; }
    if (a.asm_kg === null && a.asmi === null) a.asm_method = null;
    a.notes = form.notes.value.trim() || null;
    return a;
  }

  function flagRow(label, state, detail, words) {
    words = words || [t('low'), t('normal')];
    var cls = state === null ? 'flag-na' : state ? 'flag-low' : 'flag-ok';
    var text = state === null ? t('notDone') : state ? words[0] : words[1];
    return '<li><span>' + esc(label) + (detail ? ' <span class="muted small">' + esc(detail) + '</span>' : '') + '</span>' +
      '<span class="' + cls + '">' + esc(text) + '</span></li>';
  }

  // Section heading without its "1. " number, e.g. 'secStrength' -> 'Grip strength'.
  function sectionName(key) { return t(key).replace(/^\d\.\s*/, ''); }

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

  async function viewAssessForm(seq, patientId) {
    showLoading();
    var results = await Promise.all([
      sb.from('patients').select('*').eq('id', patientId).maybeSingle(),
      sb.from('assessments').select('height_cm').eq('patient_id', patientId)
        .not('height_cm', 'is', null).order('assessed_on', { ascending: false }).limit(1)
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    var p = results[0].data;
    if (!p) return showError(t('notFound'));
    var back = '<a class="back-link" href="#/patient/' + esc(p.id) + '">← ' + esc(p.code) + '</a>';

    // AWGS 2025 cut-offs depend on age, so a birth date is required.
    if (patientAge(p) === null) {
      main.innerHTML = back + '<div class="card stack"><p>' + esc(t('needBirthDate')) + '</p>' +
        '<a class="btn" href="#/patient/' + esc(p.id) + '/edit">' + esc(t('addBirthDate')) + '</a></div>';
      return;
    }

    var lastHeight = results[1].data && results[1].data[0] ? results[1].data[0].height_cm : null;
    var sex = p.sex, ageNow = patientAge(p), c = cutoffsFor(ageNow), S = AWGS.SCREEN;
    var items = t('sarcFItems');
    var lt = function (v) { return t('cutoff') + ' < ' + v; };

    main.innerHTML = back +
      '<h1>' + esc(t('newAssessment')) + ' · ' + esc(p.code) + '</h1>' +
      '<p class="muted small">' + esc(sexLabel(sex)) + ' · ' + ageNow + ' ' + esc(t('years')) + ' · ' +
        esc(ageNow >= 65 ? t('ageBand65') : ageNow >= 50 ? t('ageBand50') : t('under50')) + '</p>' +
      '<div class="assess-layout"><form id="assess-form" novalidate>' +
        '<div class="card"><fieldset><legend>' + esc(t('secBody')) + '</legend><div class="form-grid">' +
          '<div class="field"><label for="f-date">' + esc(t('assessedOn')) + '</label>' +
            '<input id="f-date" name="assessed_on" type="date" required max="' + today() + '" value="' + today() + '"></div>' +
          numberField('weight_kg', t('weight'), { min: 10, max: 300 }) +
          numberField('height_cm', t('height'), { min: 80, max: 250, value: lastHeight }) +
          '<div class="field"><span class="label">' + esc(t('bmi')) + '</span><div id="bmi-out" style="min-height:40px;display:flex;align-items:center">–</div></div>' +
        '</div></fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secCaseFinding')) + '</legend>' +
          '<h3>' + esc(t('sarcF')) + ' <span id="sarcf-total" class="muted small"></span></h3>' +
          AWGS.SARC_F_ITEMS.map(function (k, i) {
            return '<div class="sarcf-item" role="radiogroup" aria-label="' + esc(items[i].q) + '">' +
              '<div class="sarcf-q">' + esc(items[i].q) + '</div><div class="seg">' +
              items[i].o.map(function (label, score) {
                return '<label><input type="radio" name="' + k + '" value="' + score + '">' +
                  '<span class="pts">' + score + '</span><span>' + esc(label) + '</span></label>';
              }).join('') + '</div></div>';
          }).join('') +
          '<div class="form-grid" style="margin-top:12px">' +
            numberField('calf_cm', t('calf'), { min: 10, max: 80, hint: t('calfHint') + ' · ' + lt(S.calf[sex]) }) +
            '<div class="field"><label for="f-finger_ring_gap">' + esc(t('fingerRing')) + '</label>' +
              '<select id="f-finger_ring_gap" name="finger_ring_gap">' +
                '<option value="">' + esc(t('notDone')) + '</option>' +
                '<option value="0">' + esc(t('fingerRingNoGap')) + '</option>' +
                '<option value="1">' + esc(t('fingerRingGap')) + '</option></select>' +
              '<span class="hint">' + esc(t('fingerRingHint')) + '</span></div>' +
          '</div>' +
        '</fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secStrength')) + '</legend><div class="form-grid">' +
          numberField('grip_kg', t('grip'), { min: 0, max: 100, hint: t('gripHint') + ' · ' + lt(c.grip[sex]) }) +
        '</div></fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secMass')) + ' <span class="muted small">(' + esc(t('secMassHint')) + ')</span></legend><div class="form-grid">' +
          '<div class="field"><label for="f-asm_method">' + esc(t('asmMethod')) + '</label>' +
            '<select id="f-asm_method" name="asm_method"><option value="">' + esc(t('asmNone')) + '</option>' +
            '<option value="DXA">DXA</option><option value="BIA">BIA</option></select>' +
            '<span id="mass-cutoffs" class="hint"></span></div>' +
          numberField('asm_kg', t('asmKg'), { min: 1, max: 60, hint: t('asmKgHint') }) +
          numberField('asmi', t('asmi'), { step: '0.01', min: 1, max: 20, hint: t('asmiHint') }) +
        '</div><p id="mass-out" class="small muted" style="margin:8px 0 0"></p></fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secPerformance')) + '</legend>' +
          '<p class="small muted" style="margin:-4px 0 10px">' + esc(t('secPerformanceHint')) + '</p><div class="form-grid">' +
          numberField('chair_stand_s', t('chairStand'), { min: 0, max: 120, hint: t('cutoff') + ' ≥ ' + c.chairStand }) +
          numberField('gait_speed_ms', t('gaitSpeed'), { step: '0.01', min: 0, max: 5, hint: lt(c.gaitSpeed.toFixed(1)) }) +
          numberField('sppb', t('sppb'), { step: '1', min: 0, max: 12, hint: c.sppb === null ? t('sppbNoCutoff') : t('cutoff') + ' ≤ ' + c.sppb }) +
        '</div></fieldset></div>' +

        '<div class="card"><div class="field"><label for="f-notes">' + esc(t('notes')) + '</label>' +
          '<textarea id="f-notes" name="notes" maxlength="2000"></textarea></div>' +
          '<p id="form-error" class="error small" hidden></p>' +
          '<div class="form-actions"><button class="btn" type="submit">' + esc(t('save')) + '</button>' +
          '<a class="btn btn-ghost" href="#/patient/' + esc(p.id) + '">' + esc(t('cancel')) + '</a></div></div>' +
      '</form>' +
      '<aside class="card result-panel" id="result-panel"></aside></div>';

    var form = document.getElementById('assess-form');
    var panel = document.getElementById('result-panel');

    function update() {
      var method = form.asm_method.value;
      form.asm_kg.disabled = !method;
      form.asmi.disabled = !method;
      var a = readAssessment(form);
      var age = patientAge(p, a.assessed_on);
      var r = AWGS.evaluate(sex, age, a);
      var cc = cutoffsFor(age);
      var b = AWGS.bmi(a.weight_kg, a.height_cm);
      document.getElementById('bmi-out').textContent = b === null ? '–' : b;
      document.getElementById('sarcf-total').textContent = r.sarcF === null ? '' : '= ' + r.sarcF + ' / 10';
      document.getElementById('mass-cutoffs').textContent = method
        ? t('cutoff') + ': ASMI < ' + cc.asmi[method][sex] + ' · ASM/BMI < ' + cc.asmBmi[method][sex] : '';
      var derived = [];
      if (r.asmi !== null && a.asmi === null) derived.push('ASMI ' + r.asmi.toFixed(2));
      if (r.asmBmi !== null) derived.push('ASM/BMI ' + r.asmBmi.toFixed(2));
      document.getElementById('mass-out').textContent = derived.length ? t('derived') + ': ' + derived.join(' · ') : '';
      panel.innerHTML = resultPanel(a, r, r.result, age);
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
      var payload = Object.assign({}, cur.a, { patient_id: p.id, result: cur.r.result, criteria: 'AWGS2025' });
      if (payload.asm_method && payload.asmi === null) payload.asmi = cur.r.asmi;  // keep the derived ASMI
      var btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      btn.textContent = t('saving');
      var res = await sb.from('assessments').insert(payload).select('id').single();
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
      .select('*, patient:patients(id, code, display_name, sex, birth_date, age_years, age_recorded_on, created_at)')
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
    var pn = [t('positive'), t('negative')];
    var m = a.asm_method;

    main.innerHTML =
      '<a class="back-link no-print" href="#/patient/' + esc(p.id) + '">← ' + esc(p.code) + '</a>' +
      '<div class="page-head"><div><h1>' + esc(t('assessment')) + ' · ' + esc(p.code) + (p.display_name ? ' · ' + esc(p.display_name) : '') + '</h1>' +
        '<div class="muted small">' + fmtDate(a.assessed_on) + ' · ' + esc(sexLabel(sex)) + (age !== null ? ' · ' + age + ' ' + esc(t('years')) : '') + '</div></div>' +
        '<div class="actions no-print"><button id="print-btn" class="btn btn-ghost" type="button">' + esc(t('print')) + '</button>' +
        '<button id="delete-assessment" class="btn btn-danger" type="button">' + esc(t('del')) + '</button></div></div>' +
      (a.criteria === 'AWGS2019' ? '<p class="notice small">' + esc(t('criteria2019Note')) + '</p>' : '') +
      '<div class="assess-layout"><div>' +
        '<div class="card"><div class="table-wrap"><table class="report"><tbody>' +
          row(t('weight'), a.weight_kg) +
          row(t('height'), a.height_cm) +
          row(t('bmi'), AWGS.bmi(a.weight_kg, a.height_cm)) +
          group(sectionName('secCaseFinding')) +
          row('SARC-F', r.sarcF === null ? null : r.sarcF + ' / 10', '≥ ' + S.sarcF, r.sarcF === null ? null : r.sarcF >= S.sarcF, pn) +
          row(t('calf'), a.calf_cm, '< ' + S.calf[sex], r.lowCalf, pn) +
          row('SARC-CalF', r.sarcCalF, '≥ ' + S.sarcCalF, r.sarcCalF === null ? null : r.sarcCalF >= S.sarcCalF, pn) +
          row(t('fingerRing'), r.fingerRingGap === null ? null : (r.fingerRingGap ? t('fingerRingGap') : t('fingerRingNoGap')), '', r.fingerRingGap, pn) +
          group(sectionName('secStrength')) +
          row(t('grip'), a.grip_kg, c ? '< ' + c.grip[sex] : '', r.lowStrength) +
          group(sectionName('secMass')) +
          row(t('asmMethod'), m) +
          row(t('asmKg'), a.asm_kg) +
          row(t('asmi'), r.asmi === null ? null : r.asmi.toFixed(2), c && m ? '< ' + c.asmi[m][sex] : '', r.asmi === null || !c || !m ? null : r.asmi < c.asmi[m][sex]) +
          row('ASM/BMI', r.asmBmi === null ? null : r.asmBmi.toFixed(2), c && m ? '< ' + c.asmBmi[m][sex] : '', r.asmBmi === null || !c || !m ? null : r.asmBmi < c.asmBmi[m][sex]) +
          group(sectionName('secPerformance')) +
          row(t('chairStand'), a.chair_stand_s, c ? '≥ ' + c.chairStand : '', r.lowChairStand) +
          row(t('gaitSpeed'), a.gait_speed_ms, c ? '< ' + c.gaitSpeed.toFixed(1) : '', r.lowGaitSpeed) +
          row(t('sppb'), a.sppb, c && c.sppb !== null ? '≤ ' + c.sppb : '', r.lowSppb) +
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

  // Days after the latest assessment before a recheck is due (AWGS 2025: function every
  // 8-12 weeks once low grip is found; grip yearly when only at risk).
  var FOLLOW_UP_DAYS = { sarcopenia: 84, possible: 84, low_strength_only: 84, at_risk: 365 };

  function daysBetween(fromIso, toIso) {
    return Math.round((new Date(toIso + 'T00:00:00') - new Date(fromIso + 'T00:00:00')) / 86400000);
  }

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

    // By physician
    var byDoctor = {};
    patients.forEach(function (p) {
      var row = byDoctor[p.doctor] = byDoctor[p.doctor] || { name: p.doctor, patients: 0, sarcopenia: 0, possible: 0, last: null };
      row.patients++;
      if (p.latest && p.latest.result === 'sarcopenia') row.sarcopenia++;
      if (p.latest && p.latest.result === 'possible') row.possible++;
      if (p.latest && (!row.last || p.latest.assessed_on > row.last)) row.last = p.latest.assessed_on;
    });
    var doctorRows = Object.keys(byDoctor).map(function (k) { return byDoctor[k]; })
      .sort(function (a, b) { return b.patients - a.patients || a.name.localeCompare(b.name, 'th'); });

    // Overdue follow-ups
    var due = assessed.filter(function (p) { return FOLLOW_UP_DAYS[p.latest.result]; }).map(function (p) {
      return { p: p, overdue: daysBetween(p.latest.assessed_on, now) - FOLLOW_UP_DAYS[p.latest.result] };
    }).filter(function (x) { return x.overdue > 0; }).sort(function (a, b) { return b.overdue - a.overdue; });

    // Outcomes: first vs latest value for patients assessed at least twice. Physical
    // performance uses the meaningful-change values from AWGS 2025 material; the AWGS
    // result is compared by severity. Grip has no published MCID, so only its mean change is shown.
    var MC = AWGS.MEANINGFUL_CHANGE;
    var followed = patients.filter(function (p) { return p.history.length >= 2; });
    var outcomeMeasures = [
      { key: 'chair_stand_s', label: t('chairStand'), mcid: MC.chairStand, sign: -1, unit: t('secShort'), digits: 1 },
      { key: 'gait_speed_ms', label: t('gaitSpeed'), mcid: MC.gaitSpeed, sign: 1, unit: 'm/s', digits: 2 },
      { key: 'sppb', label: t('sppb'), mcid: MC.sppb, sign: 1, unit: t('pointsShort'), digits: 1 },
      { key: 'grip_kg', label: t('grip'), mcid: null, sign: 1, unit: t('kg'), digits: 1 }
    ];
    var outcomes = outcomeMeasures.map(function (m) {
      var o = { m: m, better: 0, same: 0, worse: 0, n: 0, sum: 0 };
      followed.forEach(function (p) {
        var vals = p.history.filter(function (a) { return a[m.key] !== null && a[m.key] !== undefined; });
        if (vals.length < 2) return;
        var change = Number(vals[0][m.key]) - Number(vals[vals.length - 1][m.key]);  // latest - first
        var gain = change * m.sign;
        o.n++;
        o.sum += change;
        if (m.mcid === null) return;
        if (gain >= m.mcid - 1e-9) o.better++;
        else if (gain <= -m.mcid + 1e-9) o.worse++;
        else o.same++;
      });
      return o;
    });
    var SEVERITY = { sarcopenia: 4, severe: 4, possible: 3, low_strength_only: 3, low_mass_only: 2, at_risk: 2, no_sarcopenia: 1, case_negative: 1 };
    var dx = { better: 0, same: 0, worse: 0, n: 0 };
    followed.forEach(function (p) {
      var ranked = p.history.filter(function (a) { return SEVERITY[a.result]; });
      if (ranked.length < 2) return;
      var first = SEVERITY[ranked[ranked.length - 1].result], last = SEVERITY[ranked[0].result];
      dx.n++;
      if (last < first) dx.better++; else if (last > first) dx.worse++; else dx.same++;
    });

    function outcomeRow(label, note, o, mean) {
      var bar = o.n && (o.better + o.same + o.worse)
        ? '<span class="stack">' + [['better', 'ok'], ['same', 'neutral'], ['worse', 'bad']].map(function (k) {
            return o[k[0]] ? '<span class="stack-seg ' + k[1] + '" style="flex:' + o[k[0]] + '" title="' + esc(t('out_' + k[0]) + ': ' + o[k[0]]) + '"></span>' : '';
          }).join('') + '</span>'
        : '';
      var counts = o.n
        ? (o.better + o.same + o.worse
            ? esc(t('out_better')) + ' ' + o.better + ' · ' + esc(t('out_same')) + ' ' + o.same + ' · ' + esc(t('out_worse')) + ' ' + o.worse
            : '') + (mean ? (o.better + o.same + o.worse ? ' · ' : '') + esc(mean) : '') + ' <span class="muted">(' + o.n + ' ' + esc(t('people')) + ')</span>'
        : '<span class="muted">' + esc(t('outNoData')) + '</span>';
      return '<li><div class="out-head"><span class="out-label">' + esc(label) + '</span>' +
        (note ? '<span class="muted small">' + esc(note) + '</span>' : '') + '</div>' + bar +
        '<div class="small out-counts">' + counts + '</div></li>';
    }
    var meanText = function (o) {
      if (!o.n) return '';
      var v = o.sum / o.n;
      return t('outMean') + ' ' + (v > 0 ? '+' : '') + v.toFixed(o.m.digits) + ' ' + o.m.unit;
    };

    var tile = function (value, label, cls) {
      return '<div class="tile' + (cls ? ' ' + cls : '') + '"><div class="tile-num">' + value + '</div><div class="tile-label">' + esc(label) + '</div></div>';
    };
    var monthLabel = function (m) {
      return m.date.toLocaleDateString(I18N.lang === 'th' ? 'th-TH' : 'en-GB', { month: 'short' });
    };

    main.innerHTML = adminTabs('summary') +
      '<div class="tiles">' + tile(patients.length, t('sumPatients')) + '</div>' +

      '<div class="card"><h2>' + esc(t('outTitle')) + '</h2>' +
        '<p class="muted small" style="margin:-4px 0 8px">' + esc(t('outHint').replace('{n}', followed.length)) + '</p>' +
        '<div class="legend small">' + [['better', 'ok'], ['same', 'neutral'], ['worse', 'bad']].map(function (k) {
          return '<span><i class="swatch ' + k[1] + '"></i>' + esc(t('out_' + k[0])) + '</span>';
        }).join('') + '</div>' +
        '<ul class="outcomes">' +
          outcomeRow(t('outDiagnosis'), t('outDiagnosisNote'), dx, '') +
          outcomes.map(function (o) {
            var note = o.m.mcid === null ? t('outNoMcid') : 'MCID ' + o.m.mcid + ' ' + o.m.unit;
            return outcomeRow(o.m.label, note, o, meanText(o));
          }).join('') +
        '</ul></div>' +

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

      '<div class="card"><div class="page-head" style="margin-bottom:8px"><h2 style="margin:0">' + esc(t('sumDueTitle')) + '</h2></div>' +
        '<p class="muted small" style="margin:0 0 10px">' + esc(t('sumDueHint')) + '</p>' +
        (due.length ? '<div class="table-wrap"><table><thead><tr><th>HN</th><th>' + esc(t('fullName')) + '</th>' +
          '<th class="hide-sm">' + esc(t('physician')) + '</th><th>' + esc(t('liveResult')) + '</th>' +
          '<th class="hide-sm">' + esc(t('lastAssessment')) + '</th><th class="num">' + esc(t('sumOverdue')) + '</th></tr></thead><tbody>' +
          due.map(function (x) {
            return '<tr><td><a href="#/patient/' + esc(x.p.id) + '">' + esc(x.p.code) + '</a></td><td>' + dash(x.p.display_name) + '</td>' +
              '<td class="hide-sm">' + esc(x.p.doctor) + '</td><td>' + badge(x.p.latest.result) + '</td>' +
              '<td class="hide-sm nowrap">' + fmtDate(x.p.latest.assessed_on) + '</td>' +
              '<td class="num">' + x.overdue + ' ' + esc(t('days')) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="muted">' + esc(t('sumNoneDue')) + '</p>') +
      '</div>' +

      '<div class="card"><h2>' + esc(t('sumByPhysician')) + '</h2>' +
        (doctorRows.length ? '<div class="table-wrap"><table><thead><tr><th>' + esc(t('physician')) + '</th>' +
          '<th class="num">' + esc(t('sumPatients')) + '</th><th class="num">Sarcopenia</th><th class="num">Possible</th>' +
          '<th class="hide-sm">' + esc(t('lastAssessment')) + '</th></tr></thead><tbody>' +
          doctorRows.map(function (r) {
            return '<tr><td>' + esc(r.name) + '</td><td class="num">' + r.patients + '</td>' +
              '<td class="num">' + r.sarcopenia + '</td><td class="num">' + r.possible + '</td>' +
              '<td class="hide-sm nowrap">' + fmtDate(r.last) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="muted">' + esc(t('noPatients')) + '</p>') +
      '</div>' +

      '<div class="card"><h2>' + esc(t('sumExport')) + '</h2>' +
        '<p class="muted small" style="margin:0 0 10px">' + esc(t('sumExportHint')) + '</p>' +
        '<div class="form-actions">' +
          '<button id="export-patients" class="btn" type="button">' + esc(t('exportPatients')) + '</button>' +
          '<button id="export-assessments" class="btn btn-ghost" type="button">' + esc(t('exportAssessments')) + '</button>' +
        '</div></div>';

    var patientCols = function (p) {
      return [p.code, p.first_name, p.last_name, patientAge(p), sexLabel(p.sex), p.doctor, p.nationality, p.diagnosis];
    };
    var patientHead = ['HN', t('firstName'), t('lastName'), t('age'), t('sex'), t('physician'), t('nationality'), t('diagnosis')];

    document.getElementById('export-patients').addEventListener('click', function () {
      downloadCsv('sarcopenia-patients-' + now + '.csv',
        patientHead.concat([t('lastAssessment'), t('liveResult'), t('sumTimesAssessed')]),
        patients.map(function (p) {
          return patientCols(p).concat([p.latest ? p.latest.assessed_on : '', p.latest ? t('results')[p.latest.result] : '', p.history.length]);
        }));
    });
    document.getElementById('export-assessments').addEventListener('click', function () {
      var fields = ['weight_kg', 'height_cm', 'calf_cm', 'finger_ring_gap', 'grip_kg', 'asm_method', 'asm_kg', 'asmi',
        'chair_stand_s', 'gait_speed_ms', 'sppb'];
      var rows = [];
      patients.forEach(function (p) {
        p.history.slice().reverse().forEach(function (a) {
          rows.push(patientCols(p).concat([a.assessed_on, patientAge(p, a.assessed_on), AWGS.sarcFTotal(a)],
            fields.map(function (f) { return a[f]; }), [a.criteria, t('results')[a.result] || a.result]));
        });
      });
      downloadCsv('sarcopenia-assessments-' + now + '.csv',
        patientHead.concat([t('assessedOn'), t('sumAgeAtAssessment'), 'SARC-F'], fields, ['criteria', t('liveResult')]), rows);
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
      if (s.user_id === me.user_id) return '<span class="muted small">(' + esc(t('you')) + ')</span>';
      var b = function (action, label, cls) {
        return '<button type="button" class="btn btn-sm ' + (cls || 'btn-ghost') + '" data-action="' + action + '" data-id="' + esc(s.user_id) + '">' + esc(label) + '</button>';
      };
      if (s.status === 'pending') return b('approved', t('approve'), ' ') + b('rejected', t('reject'), 'btn-danger');
      if (s.status === 'approved') {
        return (s.role === 'admin' ? b('role-staff', t('removeAdmin')) : b('role-admin', t('makeAdmin'))) +
          b('reset', t('resetPassword')) + b('suspended', t('suspend'), 'btn-danger');
      }
      return b('approved', t('reactivate'));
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
