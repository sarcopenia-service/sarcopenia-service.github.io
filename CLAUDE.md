# Sarcopenia Service: Project Memory

## Overview
- ชื่อแอป: **Sarcopenia Service** (ใช้ชื่อนี้ทุกที่ ห้ามใช้ "Sarcopenia Program")
- GitHub repo: `sarcopenia-service/sarcopenia-service.github.io` (Organization ของบัญชี `bubberry1123-cpu`) · เว็บ: https://sarcopenia-service.github.io/
- ผู้ใช้: นักกายภาพ/บุคลากรการแพทย์ คัดกรองผู้ป่วย
- ฟีเจอร์: คัดกรองตาม AWGS 2025 (Chen LK, Nat Aging 2025) แยกเกณฑ์อายุ 50–64 / 65+ + เก็บประวัติและติดตามผลผู้ป่วยรายคน + ล็อกอิน
- ภาษาในแอป: ไทย/อังกฤษ (สลับได้)
- คุยกับผู้ใช้เป็นภาษาไทย อธิบายทีละขั้นตอน ผู้ใช้ไม่ใช่โปรแกรมเมอร์

## Stack
- Static site: HTML + CSS + vanilla JS (ไม่มี build step ไม่ต้องใช้ Node)
- Supabase (Postgres + Auth + RLS) ผ่าน supabase-js v2 จาก CDN
- Hosting: GitHub Pages (branch `main`, root)
- เครื่องนี้มี git และ gh (ติดตั้งผ่าน winget) ไม่มี Node และ Python

## Rules
- สูตร AWGS 2025 อยู่ใน `js/awgs.js` เท่านั้น แก้แล้วต้องเพิ่ม/รันเทสใน `tests/awgs.test.html`
- ข้อความ UI ทุกข้อความต้องอยู่ใน `js/i18n.js` ทั้ง `th` และ `en`
- escape ข้อมูลผู้ใช้ด้วย `esc()` ทุกครั้งก่อนใส่ใน HTML
- สิทธิ์ข้อมูลใช้ RLS + ตาราง `staff` (status: pending/approved/rejected/suspended, role: staff/admin) ใน `supabase/schema.sql` ห้ามใส่ service_role key ในโค้ด
- ผู้ใช้ ~100 คน สมัครเองแล้วรอผู้ดูแล (3 คน) อนุมัติในหน้า #/staff ไม่พึ่งอีเมล (SMTP ฟรีของ Supabase ส่งถึงคนนอกทีมไม่ได้) ลืมรหัสผ่าน = ผู้ดูแลตั้งรหัสชั่วคราวผ่าน `admin_reset_password`
- กราฟทั้งหมดเป็น HTML/CSS ล้วน (ไม่ใช้ Chart.js) ชื่อแบบทดสอบใช้ภาษาอังกฤษตามเอกสาร AWGS 2025 ทั้งสองภาษา
- SPPB กรอก 3 ส่วน (balance, gait 4 m, chair stands) แล้ว `AWGS.sppbScore` คำนวณ; grip เก็บซ้าย/ขวา `grip_kg` = ค่าสูงสุด
- Outcome ที่ต้องกรอก (*): SPPB, Grip, BIA (InBody ทุกช่อง); 6MWT ไม่บังคับ. ASM = แขน 2 + ขา 2 จาก Segmental Lean Analysis (`AWGS.asmFromSegments`) ใช้ BIA cut-offs
- ประเภทการประเมิน `visit_type`: initial (มี SARC-F, InBody บังคับ) / reassessment (ไม่มี SARC-F, InBody optional) ค่าเริ่มต้นเลือกจากว่าผู้ป่วยเคยประเมินแล้วหรือยัง; เลขหัวข้อในฟอร์มนับด้วย CSS counter
- หน้าเว็บแสดงชื่อผู้ป่วยแบบย่อด้วย `shortName(p)` (2 ตัวอักษรแรกของชื่อและนามสกุล) เสมอ ชื่อเต็มมีเฉพาะฟอร์มแก้ไข, CSV และ Google Sheet
- ทุกเทสมีช่อง "ไม่สามารถประเมินได้" + เหตุผล (บังคับ) เก็บใน `<key>_unable_reason` (`UNABLE_TESTS` ใน app.js) ส่วน "ทำไม่ได้" ใน SPPB แต่ละท่อนคือได้ 0 คะแนน คนละความหมาย
- แก้ไขผลการประเมินที่บันทึกแล้ว (`#/assessment/<id>/edit`) และแก้ชื่อเจ้าหน้าที่ ได้เฉพาะ admin (บังคับด้วย RLS/`admin_set_name`)
- ถ้าเพิ่มคอลัมน์ใหม่ ให้ผู้ใช้รัน schema.sql ก่อน แล้วค่อย push (ไม่งั้นเว็บจริงบันทึกไม่ได้)
- `schema.sql` ต้อง idempotent เสมอ เพราะผู้ใช้อัปเดตฐานข้อมูลด้วยการรันทั้งไฟล์ซ้ำ
- `tests/ui.html` สร้างจาก `index.html` (เปลี่ยน path และใช้ `tests/mock-supabase.js`) ถ้าแก้ index.html ต้องแก้ตามด้วย
- แก้ CSS/JS แล้วต้องเปลี่ยนเลข `?v=` ใน index.html ทุกครั้ง (กันเบราว์เซอร์ใช้ไฟล์เก่าจากแคช)

## Run
- `powershell -ExecutionPolicy Bypass -File serve.ps1` แล้วเปิด http://localhost:8080 (มีใน `.claude/launch.json`)
