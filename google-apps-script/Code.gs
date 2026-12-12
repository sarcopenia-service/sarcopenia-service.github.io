/**
 * Sarcopenia Service → Google Sheets sync.
 *
 * Paste this into the Google Sheet's Extensions → Apps Script, set TOKEN, then
 * Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).
 * After changing this file: Deploy → Manage deployments → Edit → Version: New version.
 *
 * Supabase (supabase/schema.sql) posts batches of ready-made rows on every change:
 *   {"upsert": {"patients": [...], "assessments": [...]}, "delete": {"assessments": [ids]}}
 * and this script keeps one tab per kind, one row per record, matched on the id column (last).
 * New sign-ups arrive as {"signups": {"to": [admin emails], "people": [{name, email}], "waiting": n}}
 * and are emailed to the admins. Run testEmail once from the editor to allow sending email.
 *
 * If a tab's header row differs from COLUMNS below, the tab is cleared and rebuilt, so after
 * changing COLUMNS run `select private.sheets_resync();` in Supabase to fill it again.
 */

// Shared secret; the same value goes at the end of the web app URL saved in Supabase.
const TOKEN = 'PASTE_TOKEN_HERE';

// Field sent by Supabase -> column header, in sheet order.
const TABS = {
  patients: {
    tab: 'Patients',
    columns: [
      ['hn', 'HN'], ['first_name', 'First name'], ['last_name', 'Last name'], ['age', 'Age (years)'],
      ['sex', 'Sex'], ['nationality', 'Nationality'], ['care_setting', 'OPD/IPD'], ['diagnosis', 'Diagnosis'], ['physician', 'Physician']
    ]
  },
  assessments: {
    tab: 'Assessments',
    columns: [
      ['date', 'Date'], ['visit', 'Visit'], ['hn', 'HN'], ['first_name', 'First name'], ['last_name', 'Last name'],
      ['age', 'Age (years)'], ['sex', 'Sex'], ['nationality', 'Nationality'], ['care_setting', 'OPD/IPD'], ['diagnosis', 'Diagnosis'],
      // InBody
      ['height_cm', 'Height (cm)'], ['weight_kg', 'Weight (kg)'], ['bmi', 'BMI (kg/m²)'], ['smm_kg', 'SMM (kg)'],
      ['fat_mass_kg', 'Body fat mass (kg)'], ['lean_right_arm_kg', 'Lean right arm (kg)'],
      ['lean_left_arm_kg', 'Lean left arm (kg)'], ['lean_trunk_kg', 'Lean trunk (kg)'],
      ['lean_right_leg_kg', 'Lean right leg (kg)'], ['lean_left_leg_kg', 'Lean left leg (kg)'],
      ['asm_kg', 'ASM (kg)'], ['asmi', 'ASM/height² (kg/m²)'], ['balance_upper', 'Balance upper'],
      ['balance_lower', 'Balance lower'], ['balance_upper_lower', 'Balance upper-lower'],
      // Handgrip
      ['grip_right_kg', 'Grip right (kg)'], ['grip_left_kg', 'Grip left (kg)'], ['grip_kg', 'Grip max (kg)'],
      // SPPB
      ['sppb_side_by_side', 'SPPB side-by-side 10 s'], ['sppb_semi_tandem', 'SPPB semi-tandem 10 s'],
      ['sppb_tandem_s', 'SPPB tandem (s)'], ['sppb_gait_s', 'SPPB gait 4 m (s)'],
      ['sppb_chair_s', 'SPPB 5 chair stands (s)'], ['sppb', 'SPPB total (0-12)'],
      ['sixmwt_m', '6MWT (m)'],
      // Why a test could not be assessed
      ['sarcf_unable_reason', 'SARC-F unable: reason'], ['grip_unable_reason', 'Grip unable: reason'],
      ['inbody_unable_reason', 'InBody unable: reason'], ['sppb_unable_reason', 'SPPB unable: reason'],
      ['sixmwt_unable_reason', '6MWT unable: reason'],
      ['result', 'Result'], ['physician', 'Physician'], ['assessor', 'Assessor']
    ]
  }
};

const SITE_URL = 'https://sarcopenia-service.github.io/#/admin/staff';

const RESULTS = {
  incomplete: 'Insufficient data',
  not_applicable: 'Outside age range (under 50)',
  case_negative: 'Negative screen',
  needs_assessment: 'Positive screen: test grip next',
  no_sarcopenia: 'No sarcopenia',
  at_risk: 'At risk for sarcopenia',
  possible: 'Possible sarcopenia',
  low_strength_only: 'Low grip, normal muscle mass',
  low_mass_only: 'Low muscle mass, normal grip',
  sarcopenia: 'Sarcopenia confirmed',
  severe: 'Severe sarcopenia (AWGS 2019)'
};

function doPost(e) {
  if (!e || !e.parameter || e.parameter.token !== TOKEN || TOKEN === 'PASTE_TOKEN_HERE') return reply('forbidden');
  const msg = JSON.parse(e.postData.contents);
  if (msg.signups) { emailSignups(msg.signups); return reply('ok'); }
  const upserts = msg.upsert || {};
  const deletes = msg.delete || {};

  const lock = LockService.getScriptLock();
  lock.waitLock(120000);
  try {
    Object.keys(TABS).forEach(function (name) {
      const up = upserts[name] || [];
      const del = deletes[name] || [];
      if (!up.length && !del.length) return;
      const cfg = TABS[name];
      const sheet = sheetFor(cfg);
      upsertRows(sheet, cfg, up);
      deleteRows(sheet, cfg, del);
    });
  } finally {
    lock.releaseLock();
  }
  return reply('ok');
}

// Returns the tab, creating it (or rebuilding it if its header row is out of date).
function sheetFor(cfg) {
  const header = cfg.columns.map(function (c) { return c[1]; }).concat(['id']);
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = book.getSheetByName(cfg.tab) || book.insertSheet(cfg.tab);
  const width = sheet.getLastColumn();
  const current = width ? sheet.getRange(1, 1, 1, width).getValues()[0].map(String) : [];
  if (current.join('\t') !== header.join('\t')) {
    sheet.clear();
    sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// id -> row number.
function rowsById(sheet, cfg) {
  const col = cfg.columns.length + 1;
  const last = sheet.getLastRow();
  const map = {};
  if (last >= 2) {
    sheet.getRange(2, col, last - 1, 1).getValues().forEach(function (r, i) { map[String(r[0])] = i + 2; });
  }
  return map;
}

function upsertRows(sheet, cfg, records) {
  if (!records.length) return;
  const rows = rowsById(sheet, cfg);
  let next = sheet.getLastRow() + 1;
  records.forEach(function (rec) {
    const values = cfg.columns.map(function (c) { return cell(c[0], rec[c[0]]); }).concat([rec.id]);
    let row = rows[rec.id];
    if (!row) { row = next++; rows[rec.id] = row; }
    sheet.getRange(row, 1, 1, values.length).setValues([values]);
  });
}

function deleteRows(sheet, cfg, ids) {
  if (!ids.length) return;
  const rows = rowsById(sheet, cfg);
  ids.map(function (id) { return rows[String(id)]; })
    .filter(function (r) { return r > 1; })
    .sort(function (a, b) { return b - a; })
    .forEach(function (r) { sheet.deleteRow(r); });
}

function cell(field, v) {
  if (v === null || v === undefined) return '';
  if (field === 'result') return RESULTS[v] || v;
  // Text typed by users must not turn into a formula.
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

// One plain-text email to all admins. Names are typed by strangers, so they are cut to one short line.
function emailSignups(s) {
  const people = s.people.map(function (p, i) {
    return (i + 1) + '. ' + String(p.name || '-').replace(/\s+/g, ' ').slice(0, 80) + ' (' + p.email + ')';
  });
  MailApp.sendEmail({
    to: s.to.join(','),
    name: 'Sarcopenia Service',
    subject: 'Sarcopenia Service: มีผู้สมัครใหม่ ' + people.length + ' คน รออนุมัติ',
    body: 'มีเจ้าหน้าที่สมัครใช้งานใหม่\n\n' + people.join('\n') +
      '\n\nรออนุมัติทั้งหมด ' + s.waiting + ' คน\nเข้าไปอนุมัติ: ' + SITE_URL +
      '\n\nก่อนอนุมัติ โปรดตรวจว่าเป็นเจ้าหน้าที่จริง เพราะผู้ที่ได้รับอนุมัติจะเห็นข้อมูลผู้ป่วย'
  });
}

// Run this from the editor: asks for permission to send email, then emails you a sample.
function testEmail() {
  emailSignups({ to: [Session.getEffectiveUser().getEmail()], people: [{ name: 'ทดสอบ ระบบแจ้งเตือน', email: 'test@example.com' }], waiting: 1 });
}

function reply(text) {
  return ContentService.createTextOutput(text);
}
