// Sarcopenia Service: single-page app. Routes (location.hash):
//   #/patients                 patient list
//   #/patients/new             new patient form
//   #/patient/<id>             patient summary, history and trends
//   #/patient/<id>/edit        edit patient
//   #/patient/<id>/assess      new assessment
//   #/assessment/<id>          assessment report
(function () {
  'use strict';

  var t = I18N.t;
  var cfg = window.SARCOPENIA_CONFIG || {};
  var main = document.getElementById('main');
  var langBtn = document.getElementById('lang-btn');
  var signoutBtn = document.getElementById('signout-btn');
  var userEmail = document.getElementById('user-email');

  var sb = null;
  var session = null;
  var staffOk = null;      // null = not checked yet for this session
  var renderSeq = 0;       // bumps on every render so slow requests can't paint over a newer page
  var charts = [];

  var NUMERIC_FIELDS = ['weight_kg', 'height_cm', 'calf_cm', 'grip_kg', 'chair_stand_s', 'gait_speed_ms', 'sppb', 'asmi'];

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
    if (result === 'possible' || result === 'needs_assessment' || result === 'low_mass_only') return 'warn';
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

  function updateHeader() {
    langBtn.textContent = t('langToggle');
    signoutBtn.textContent = t('signOut');
    signoutBtn.hidden = !session;
    userEmail.textContent = session ? session.user.email : '';
  }

  async function checkStaff() {
    var res = await sb.rpc('is_staff');
    if (res.error) throw res.error;
    return res.data === true;
  }

  async function render() {
    var seq = ++renderSeq;
    destroyCharts();
    updateHeader();
    window.scrollTo(0, 0);

    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !sb) return viewSetup();
    if (!session) return viewLogin();

    try {
      if (staffOk === null) {
        showLoading();
        var ok = await checkStaff();
        if (stale(seq)) return;
        staffOk = ok;
      }
      if (!staffOk) return viewNotStaff();

      var parts = location.hash.replace(/^#\/?/, '').split('/');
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

  function viewNotStaff() {
    main.innerHTML = '<div class="login-wrap card"><h1>' + esc(t('notStaffTitle')) + '</h1><p class="muted">' + esc(t('notStaffBody')) + '</p></div>';
  }

  function viewLogin() {
    main.innerHTML =
      '<div class="login-wrap">' +
        '<h1>' + esc(t('appName')) + '</h1>' +
        '<p class="muted">' + esc(t('tagline')) + '</p>' +
        '<form id="login-form" class="card stack" novalidate>' +
          '<div class="field"><label for="login-email">' + esc(t('email')) + '</label>' +
            '<input id="login-email" name="email" type="email" autocomplete="username" required></div>' +
          '<div class="field"><label for="login-password">' + esc(t('password')) + '</label>' +
            '<input id="login-password" name="password" type="password" autocomplete="current-password" required></div>' +
          '<p id="login-error" class="error small" hidden></p>' +
          '<button class="btn" type="submit" style="width:100%">' + esc(t('signIn')) + '</button>' +
        '</form>' +
      '</div>';

    var form = document.getElementById('login-form');
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = form.querySelector('button');
      var errEl = document.getElementById('login-error');
      btn.disabled = true;
      btn.textContent = t('signingIn');
      errEl.hidden = true;
      var res = await sb.auth.signInWithPassword({
        email: form.email.value.trim(),
        password: form.password.value
      });
      if (res.error) {
        btn.disabled = false;
        btn.textContent = t('signIn');
        errEl.textContent = t('signInFailed');
        errEl.hidden = false;
      }
      // On success onAuthStateChange re-renders.
    });
  }

  // Views: patients ----------------------------------------------------------

  async function viewPatients(seq) {
    showLoading();
    var res = await sb.from('patients')
      .select('id, code, display_name, sex, birth_date, created_at, assessments(assessed_on, result, created_at)')
      .order('created_at', { ascending: false });
    if (stale(seq)) return;
    if (res.error) throw res.error;
    var patients = res.data.map(function (p) {
      p.latest = p.assessments.slice().sort(latestFirst)[0] || null;
      return p;
    });

    main.innerHTML =
      '<div class="page-head"><h1>' + esc(t('patients')) + '</h1>' +
        '<div class="actions"><a class="btn" href="#/patients/new">+ ' + esc(t('newPatient')) + '</a></div></div>' +
      '<div class="card">' +
        '<input id="patient-search" class="search" type="search" placeholder="' + esc(t('searchPatients')) + '" aria-label="' + esc(t('searchPatients')) + '">' +
        '<div class="table-wrap" style="margin-top:12px"><table>' +
          '<thead><tr><th>' + esc(t('code')) + '</th><th>' + esc(t('displayName')) + '</th>' +
          '<th class="hide-sm">' + esc(t('sex')) + '</th><th class="num hide-sm">' + esc(t('age')) + '</th>' +
          '<th>' + esc(t('lastAssessment')) + '</th></tr></thead>' +
          '<tbody id="patient-rows"></tbody></table></div>' +
      '</div>';

    var rows = document.getElementById('patient-rows');
    function paint(q) {
      q = q.trim().toLowerCase();
      var list = patients.filter(function (p) {
        return !q || p.code.toLowerCase().indexOf(q) !== -1 || (p.display_name || '').toLowerCase().indexOf(q) !== -1;
      });
      if (!list.length) {
        rows.innerHTML = '<tr><td colspan="5" class="muted center">' + esc(patients.length ? t('notFound') : t('noPatients')) + '</td></tr>';
        return;
      }
      rows.innerHTML = list.map(function (p) {
        var age = AWGS.ageOn(p.birth_date);
        return '<tr class="clickable" data-id="' + esc(p.id) + '">' +
          '<td><a href="#/patient/' + esc(p.id) + '">' + esc(p.code) + '</a></td>' +
          '<td>' + dash(p.display_name) + '</td>' +
          '<td class="hide-sm">' + esc(sexLabel(p.sex)) + '</td>' +
          '<td class="num hide-sm">' + dash(age) + '</td>' +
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
    var p = { code: '', display_name: '', sex: '', birth_date: '', phone: '', notes: '' };
    if (id) {
      showLoading();
      var res = await sb.from('patients').select('*').eq('id', id).maybeSingle();
      if (stale(seq)) return;
      if (res.error) throw res.error;
      if (!res.data) return showError(t('notFound'));
      p = res.data;
    }
    var backHref = id ? '#/patient/' + esc(id) : '#/patients';

    main.innerHTML =
      '<a class="back-link" href="' + backHref + '">← ' + esc(t('back')) + '</a>' +
      '<h1>' + esc(id ? t('editPatient') : t('newPatient')) + '</h1>' +
      '<form id="patient-form" class="card">' +
        '<div class="form-grid">' +
          '<div class="field"><label for="f-code">' + esc(t('code')) + ' *</label>' +
            '<input id="f-code" name="code" required maxlength="40" value="' + esc(p.code) + '"></div>' +
          '<div class="field"><label for="f-name">' + esc(t('displayName')) + '</label>' +
            '<input id="f-name" name="display_name" maxlength="80" value="' + esc(p.display_name) + '">' +
            '<span class="hint">' + esc(t('displayNameHint')) + '</span></div>' +
          '<div class="field"><span class="label">' + esc(t('sex')) + ' *</span><div class="radio-row">' +
            '<label><input type="radio" name="sex" value="M" required' + (p.sex === 'M' ? ' checked' : '') + '> ' + esc(t('male')) + '</label>' +
            '<label><input type="radio" name="sex" value="F"' + (p.sex === 'F' ? ' checked' : '') + '> ' + esc(t('female')) + '</label>' +
          '</div></div>' +
          '<div class="field"><label for="f-birth">' + esc(t('birthDate')) + '</label>' +
            '<input id="f-birth" name="birth_date" type="date" max="' + today() + '" value="' + esc(p.birth_date) + '"></div>' +
          '<div class="field"><label for="f-phone">' + esc(t('phone')) + '</label>' +
            '<input id="f-phone" name="phone" type="tel" maxlength="30" value="' + esc(p.phone) + '"></div>' +
        '</div>' +
        '<div class="field" style="margin-top:12px"><label for="f-notes">' + esc(t('notes')) + '</label>' +
          '<textarea id="f-notes" name="notes" maxlength="2000">' + esc(p.notes) + '</textarea></div>' +
        '<p id="form-error" class="error small" hidden></p>' +
        '<div class="form-actions"><button class="btn" type="submit">' + esc(t('save')) + '</button>' +
          '<a class="btn btn-ghost" href="' + backHref + '">' + esc(t('cancel')) + '</a></div>' +
      '</form>';

    var form = document.getElementById('patient-form');
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = form.querySelector('button[type=submit]');
      var errEl = document.getElementById('form-error');
      var payload = {
        code: form.code.value.trim(),
        display_name: form.display_name.value.trim() || null,
        sex: form.sex.value,
        birth_date: form.birth_date.value || null,
        phone: form.phone.value.trim() || null,
        notes: form.notes.value.trim() || null
      };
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
      sb.from('assessments').select('*').eq('patient_id', id)
    ]);
    if (stale(seq)) return;
    if (results[0].error) throw results[0].error;
    if (results[1].error) throw results[1].error;
    var p = results[0].data;
    if (!p) return showError(t('notFound'));
    var list = results[1].data.sort(latestFirst);
    var age = AWGS.ageOn(p.birth_date);

    main.innerHTML =
      '<a class="back-link" href="#/patients">← ' + esc(t('patients')) + '</a>' +
      '<div class="page-head"><h1>' + esc(p.code) + (p.display_name ? ' · ' + esc(p.display_name) : '') + '</h1>' +
        '<div class="actions">' +
          '<a class="btn" href="#/patient/' + esc(p.id) + '/assess">+ ' + esc(t('newAssessment')) + '</a>' +
          '<a class="btn btn-ghost" href="#/patient/' + esc(p.id) + '/edit">' + esc(t('edit')) + '</a>' +
          '<button id="delete-patient" class="btn btn-danger" type="button">' + esc(t('del')) + '</button>' +
        '</div></div>' +
      '<div class="card"><div class="info-grid">' +
        '<div><div class="k">' + esc(t('sex')) + '</div><div class="v">' + esc(sexLabel(p.sex)) + '</div></div>' +
        '<div><div class="k">' + esc(t('age')) + '</div><div class="v">' + (age === null ? '–' : age + ' ' + esc(t('years'))) + '</div></div>' +
        '<div><div class="k">' + esc(t('birthDate')) + '</div><div class="v">' + fmtDate(p.birth_date) + '</div></div>' +
        '<div><div class="k">' + esc(t('phone')) + '</div><div class="v">' + dash(p.phone) + '</div></div>' +
      '</div>' + (p.notes ? '<p class="small" style="margin:12px 0 0;white-space:pre-wrap">' + esc(p.notes) + '</p>' : '') + '</div>' +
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

    drawTrends(p.sex, list.slice().reverse());
  }

  function drawTrends(sex, chronological) {
    if (typeof Chart === 'undefined') return;
    var C = AWGS.CUTOFFS;
    var metrics = [
      { key: 'grip_kg', label: t('grip'), cutoff: C.grip[sex] },
      { key: 'calf_cm', label: t('calf'), cutoff: C.calf[sex] },
      { key: 'chair_stand_s', label: t('chairStand'), cutoff: C.chairStand },
      { key: 'gait_speed_ms', label: t('gaitSpeed'), cutoff: C.gaitSpeed }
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
      charts.push(new Chart(wrap.querySelector('canvas'), {
        type: 'line',
        data: {
          labels: labels,
          datasets: [
            { label: m.label, data: pts.map(function (a) { return Number(a[m.key]); }),
              borderColor: accent, backgroundColor: accent, borderWidth: 2, pointRadius: 4, tension: 0 },
            { label: t('cutoff'), data: pts.map(function () { return m.cutoff; }),
              borderColor: bad, borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0 }
          ]
        },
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
    a.asm_method = form.asm_method.value || null;
    if (!a.asm_method || a.asmi === null) { a.asm_method = null; a.asmi = null; }
    a.notes = form.notes.value.trim() || null;
    return a;
  }

  function flagRow(label, state, detail) {
    var cls = state === null ? 'flag-na' : state ? 'flag-low' : 'flag-ok';
    var text = state === null ? t('notDone') : state ? t('low') : t('normal');
    return '<li><span>' + esc(label) + (detail ? ' <span class="muted small">' + esc(detail) + '</span>' : '') + '</span>' +
      '<span class="' + cls + '">' + esc(text) + '</span></li>';
  }

  // Section heading without its "1. " number, e.g. 'secStrength' -> 'Muscle strength'.
  function sectionName(key) { return t(key).replace(/^\d\.\s*/, ''); }

  function resultPanel(a, r, result) {
    var cf = r.caseFinding === null ? '<span class="flag-na">' + esc(t('notDone')) + '</span>'
      : r.caseFinding ? '<span class="flag-low">' + esc(t('positive')) + '</span>'
      : '<span class="flag-ok">' + esc(t('negative')) + '</span>';
    var cfDetail = [];
    if (r.sarcF !== null) cfDetail.push('SARC-F ' + r.sarcF);
    if (r.sarcCalF !== null) cfDetail.push('SARC-CalF ' + r.sarcCalF);
    return '<div class="muted small">' + esc(t('liveResult')) + '</div>' +
      '<div class="result-title ' + tone(result) + '">' + esc(t('results')[result]) + '</div>' +
      '<ul class="flag-list">' +
        '<li><span>' + esc(t('caseFinding')) + (cfDetail.length ? ' <span class="muted small">' + esc(cfDetail.join(' · ')) + '</span>' : '') + '</span>' + cf + '</li>' +
        flagRow(sectionName('secStrength'), r.lowStrength) +
        flagRow(sectionName('secPerformance'), r.lowPerformance) +
        flagRow(sectionName('secMass'), r.lowMass, a.asm_method || '') +
      '</ul>' +
      '<h3 style="margin-top:14px">' + esc(t('recommendation')) + '</h3>' +
      '<p class="small" style="margin:0">' + esc(t('advice')[result]) + '</p>' +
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
    var lastHeight = results[1].data && results[1].data[0] ? results[1].data[0].height_cm : null;
    var C = AWGS.CUTOFFS, sex = p.sex;
    var items = t('sarcFItems');

    main.innerHTML =
      '<a class="back-link" href="#/patient/' + esc(p.id) + '">← ' + esc(p.code) + '</a>' +
      '<h1>' + esc(t('newAssessment')) + ' · ' + esc(p.code) + '</h1>' +
      '<p class="muted small">' + esc(sexLabel(sex)) + (AWGS.ageOn(p.birth_date) !== null ? ' · ' + AWGS.ageOn(p.birth_date) + ' ' + esc(t('years')) : '') + '</p>' +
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
            numberField('calf_cm', t('calf'), { min: 10, max: 80, hint: t('cutoff') + ' < ' + C.calf[sex] }) +
          '</div>' +
        '</fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secStrength')) + '</legend><div class="form-grid">' +
          numberField('grip_kg', t('grip'), { min: 0, max: 100, hint: t('gripHint') + ' · ' + t('cutoff') + ' < ' + C.grip[sex] }) +
        '</div></fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secPerformance')) + ' <span class="muted small">(' + esc(t('secPerformanceHint')) + ')</span></legend><div class="form-grid">' +
          numberField('chair_stand_s', t('chairStand'), { min: 0, max: 120, hint: t('cutoff') + ' ≥ ' + C.chairStand }) +
          numberField('gait_speed_ms', t('gaitSpeed'), { step: '0.01', min: 0, max: 5, hint: t('cutoff') + ' < ' + C.gaitSpeed.toFixed(1) }) +
          numberField('sppb', t('sppb'), { step: '1', min: 0, max: 12, hint: t('cutoff') + ' ≤ ' + C.sppb }) +
        '</div></fieldset></div>' +

        '<div class="card"><fieldset><legend>' + esc(t('secMass')) + ' <span class="muted small">(' + esc(t('secMassHint')) + ')</span></legend><div class="form-grid">' +
          '<div class="field"><label for="f-asm_method">' + esc(t('asmMethod')) + '</label>' +
            '<select id="f-asm_method" name="asm_method"><option value="">' + esc(t('asmNone')) + '</option>' +
            '<option value="DXA">DXA (' + t('cutoff') + ' < ' + C.asmi.DXA[sex] + ')</option>' +
            '<option value="BIA">BIA (' + t('cutoff') + ' < ' + C.asmi.BIA[sex] + ')</option></select></div>' +
          numberField('asmi', t('asmi'), { step: '0.01', min: 1, max: 20 }) +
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
    var asmiInput = form.asmi;

    function update() {
      asmiInput.disabled = !form.asm_method.value;
      var a = readAssessment(form);
      var r = AWGS.evaluate(sex, a);
      var b = AWGS.bmi(a.weight_kg, a.height_cm);
      document.getElementById('bmi-out').textContent = b === null ? '–' : b;
      document.getElementById('sarcf-total').textContent = r.sarcF === null ? '' : '= ' + r.sarcF + ' / 10';
      panel.innerHTML = resultPanel(a, r, r.result);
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
      var payload = Object.assign({}, cur.a, { patient_id: p.id, result: cur.r.result });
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
      .select('*, patient:patients(id, code, display_name, sex, birth_date)')
      .eq('id', id).maybeSingle();
    if (stale(seq)) return;
    if (res.error) throw res.error;
    var a = res.data;
    if (!a) return showError(t('notFound'));
    var p = a.patient, sex = p.sex, C = AWGS.CUTOFFS;
    var r = AWGS.evaluate(sex, a);
    var age = AWGS.ageOn(p.birth_date, a.assessed_on);

    // screening: label the state positive/negative instead of low/normal.
    function row(label, value, cutoff, state, screening) {
      var cls = state === null || state === undefined ? '' : state ? 'flag-low' : 'flag-ok';
      var text = state === null || state === undefined ? ''
        : screening ? (state ? t('positive') : t('negative'))
        : (state ? t('low') : t('normal'));
      return '<tr><td>' + esc(label) + '</td><td class="num">' + dash(value) + '</td>' +
        '<td class="muted small">' + esc(cutoff || '') + '</td><td class="' + cls + '">' + esc(text) + '</td></tr>';
    }
    var chair = a.chair_stand_s, gait = a.gait_speed_ms;

    main.innerHTML =
      '<a class="back-link no-print" href="#/patient/' + esc(p.id) + '">← ' + esc(p.code) + '</a>' +
      '<div class="page-head"><div><h1>' + esc(t('assessment')) + ' · ' + esc(p.code) + (p.display_name ? ' · ' + esc(p.display_name) : '') + '</h1>' +
        '<div class="muted small">' + fmtDate(a.assessed_on) + ' · ' + esc(sexLabel(sex)) + (age !== null ? ' · ' + age + ' ' + esc(t('years')) : '') + '</div></div>' +
        '<div class="actions no-print"><button id="print-btn" class="btn btn-ghost" type="button">' + esc(t('print')) + '</button>' +
        '<button id="delete-assessment" class="btn btn-danger" type="button">' + esc(t('del')) + '</button></div></div>' +
      '<div class="assess-layout"><div>' +
        '<div class="card"><div class="table-wrap"><table><tbody>' +
          row(t('weight'), a.weight_kg) +
          row(t('height'), a.height_cm) +
          row(t('bmi'), AWGS.bmi(a.weight_kg, a.height_cm)) +
          row('SARC-F', r.sarcF === null ? null : r.sarcF + ' / 10', '≥ ' + C.sarcF, r.sarcF === null ? null : r.sarcF >= C.sarcF, true) +
          row(t('calf'), a.calf_cm, '< ' + C.calf[sex], r.lowCalf) +
          row('SARC-CalF', r.sarcCalF, '≥ ' + C.sarcCalF, r.sarcCalF === null ? null : r.sarcCalF >= C.sarcCalF, true) +
          row(t('grip'), a.grip_kg, '< ' + C.grip[sex], r.lowStrength) +
          row(t('chairStand'), chair, '≥ ' + C.chairStand, chair === null ? null : chair >= C.chairStand) +
          row(t('gaitSpeed'), gait, '< ' + C.gaitSpeed.toFixed(1), gait === null ? null : gait < C.gaitSpeed) +
          row(t('sppb'), a.sppb, '≤ ' + C.sppb, a.sppb === null ? null : a.sppb <= C.sppb) +
          row(t('asmi') + (a.asm_method ? ' (' + a.asm_method + ')' : ''), a.asmi,
              a.asm_method ? '< ' + C.asmi[a.asm_method][sex] : '', r.lowMass) +
        '</tbody></table></div></div>' +
        (a.notes ? '<div class="card"><h3>' + esc(t('notes')) + '</h3><p style="margin:0;white-space:pre-wrap">' + esc(a.notes) + '</p></div>' : '') +
      '</div><aside class="card result-panel">' + resultPanel(a, r, a.result) + '</aside></div>';

    document.getElementById('print-btn').addEventListener('click', function () { window.print(); });
    document.getElementById('delete-assessment').addEventListener('click', async function () {
      if (!confirm(t('confirmDeleteAssessment'))) return;
      var del = await sb.from('assessments').delete().eq('id', a.id);
      if (del.error) return showError(del.error);
      go('#/patient/' + p.id);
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
        staffOk = null;
        render();
      } else {
        updateHeader();
      }
    });
  } else {
    render();
  }
})();
