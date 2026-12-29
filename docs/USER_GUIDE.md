# User Guide

A short guide for each of the four roles in the College Placement Portal.  
Everyone signs in at the same login screen—**there is no role selector**. The portal opens the right workspace based on your account.

> **Password resets & activation:** New accounts receive a single-use expiring link by email. If you forget your password, click **Forgot password?** on the sign-in screen. All new passwords must be at least **12 characters** long.

---

## 1. Student

Your home screen is the **Board**, designed to show what needs your attention first.

### Board (Home)
- Open drives you are eligible for are listed in order of closing time, with the **time left** most prominent.
- Drives closing within **3 days** are highlighted in amber with **Closing soon**.
- Click **Register** (filled button) to apply before the deadline.
- If you withdrew earlier and change your mind before the deadline, click **Re-register** (outlined button). You must still meet the eligibility rules.
- Below the open drives, your applications show a round-by-round progress line and status:
  - **Registered** — you are in the drive
  - **Shortlisted** — cleared a non-final round
  - **Selected** — cleared the final round
  - **Not selected** — did not clear a round or were marked absent
  - **Withdrawn** — you withdrew before the deadline
- Drives you applied to stay visible even after they close.

### Drive details
- Click any drive to see the full role description, location, package, drive date, deadline (India time), attachments, and your round results.
- You can download drive attachments (PDF, DOCX, XLSX, PNG, JPEG) and withdraw while registered before the deadline.
- For **In portal** drives, tick the consent checkbox if you agree to share your details and resume with the company.
- For **Company form** drives:
  1. Click **Open company form** (opens the external `https://` link and records **Link opened** — this never counts as registering).
  2. After submitting on the company site, upload a PNG, JPG, or PDF screenshot (max 5 MB, stored privately for you, Placement Officers, and Super Admins), choose whether you agree to share your details, and click **I have submitted**.
  3. Statuses: **Not registered**, **Link opened**, **Submitted (not verified)**, **Confirmed**, or **Rejected**. If rejected, you see the reason and (when your first submission was on time) have **48 hours** from rejection to resubmit.
  4. **Important:** withdrawing in the portal does **not** cancel a submission already sent to the company.

### Prep
- Search and filter **Aptitude**, **Technical**, and **Interview** resources.
- Download uploaded files or click **Open link** (opens another website over HTTPS).

### Alerts
- View drive announcements and status updates (dates shown in India time like `5 Feb 2027, 5:00 pm`).
- Filter between **All** and **Unread**, mark individual alerts read, or click **Mark all read**.

### Profile
- Shows your **name**, **register number**, **email**, **course**, **batch year**, **CGPA** (optional—shows **Not provided** when empty), and **resume**. *(Active arrears are kept internally for eligibility rules and are not shown on your profile.)*
- Update your **display name** and **CGPA** directly under **Display name and CGPA**—no coordinator approval is needed for CGPA, and leaving it blank clears it.
- Upload or replace your **resume (PDF only, max 5 MB)**—click **Open resume** to view it in a new tab or **Download PDF** to save it. Resumes are visible only to you and Placement Officers (never Staff Coordinators or other students).
- **Change email address:** enter a new email and click **Send confirmation link**. Your old email stays active until you open the link sent to the new address and confirm it. Emails already in use are refused.
- **Request academic record change:** submit changes to your **register number**, **course**, or **batch year** (with an optional note). The **Staff Coordinator of your current course** reviews the request—your old values stay in effect until approved. Register numbers already in use are refused.
- Click **Change password** to update your password and sign out any other devices.

---

## 2. Staff Coordinator (own course only)

Staff Coordinators track participation, students, and results **only for their assigned course**. You cannot edit drives, upload results, view student resumes, or access other courses.

### Drives (`/coordinator`)
- Shows your course name (Computer Science always displays **Aided** or **Unaided**), a **Read-only view** badge, and summary totals: Active students, Open drives, Registrations, and Selected.
- Each drive shows how many eligible students have registered and highlights pending follow-ups in amber (for example **4 not registered yet** on an open drive).
- Click **View details** on any drive to see three tabs:
  1. **Not registered** — eligible students from your course who have not applied yet (withdrawn students are marked **Withdrawn** so you can follow up).
  2. **Registered** — everyone from your course who applied, with their current status and registration time.
  3. **Results** — round-by-round outcomes (`Cleared`, `Not cleared`, `Absent`, or `Pending`) with the final round marked **(Final)**.
  4. **Company form status** (for Company form drives) — see statuses for your own course only (**Not registered**, **Link opened**, **Submitted (not verified)**, **Confirmed**, or **Rejected**) with a **Has not submitted** filter. Proof screenshots remain private to students, Officers, and Super Admins.

### Students (`/coordinator/students`)
- **Pending profile change requests:** approve or reject student requests to change register number, course, or batch year for students **currently in your course** (with an optional note). Students are notified automatically.
- **Student list (read-only):** view name, register number, batch year, account status (**Not activated**, **Never signed in**, or **Last signed in** in India time), number of drives registered for, and any selection.
- Search by name or register number, and filter by **Never signed in** or **Not registered for any drive**.

---

## 3. Placement Officer

The officer workspace is an efficient posting and results desk covering all courses.

### Companies (`/officer/companies`)
- Add and edit companies (optional website link must use `https://`). Search by name.

### Drives (`/officer`)
- Create draft drives linked to a company, with drive date, closing deadline, location, package details, maximum arrears, eligible batch years, eligible courses, and registration type (**In portal** or **Company form** with an `https://` link). (Drives do not filter by CGPA.)
- Eligible courses are grouped under **Aided** and **Unaided**, with **Select all** and **Clear** controls for each group. Only clean course names appear under the group headings.
- Open a drive to:
  - **Edit eligibility** (if a drive is already published, newly eligible students are automatically notified without duplicates).
  - Add or reorder **Rounds** (mark at most **one** final round, and it must be the highest-numbered round).
  - Upload **Attachments** (visible to officers, targeted-course Staff Coordinators, and eligible/applied students).
  - **Publish drive** — review the pre-publish warning (shows how many active students match and warns if `0` match or if no courses are selected), then click **Confirm publish**.
  - **Company form submissions** (for Company form drives) — view privately stored proof screenshots (PNG, JPG, or PDF), **Confirm** or **Reject** with a reason (rejected students get 48 hours from rejection to resubmit if their first submission was on time), and upload the company's applicant CSV (`register_no`) with preview before confirming. Manual confirmation and company CSV import work even after the deadline or after the drive is closed, without assuming share consent.
  - **Export for company** — download registered students who agreed to share their details as a formula-safe **CSV** (`name`, `register_no`, `email`, `course`, `stream`, `batch_year`, `resume_file`) and their resumes as a **ZIP**.
  - Close or cancel a drive when needed.

### Students (`/officer/students`)
- Search and browse students across courses and download their resumes (PDF).
- **Import students by CSV:**
  1. Upload a `.csv` file with required columns: `name`, `email`, `register_no`, `course_name`, `stream`, `batch_year`, `arrears` (where `stream` is `aided` or `unaided`—do **not** use department codes). Optional column `cgpa` may be left blank or omitted. You can download a template using **Download sample CSV**.
  2. Click **Preview CSV** to check for duplicate emails, duplicate register numbers, invalid values, unknown courses, or staff email collisions.
  3. Saving is **all or nothing**—fix any reported rows and preview again before confirming.

### Results (`/officer/results`)
- Choose a drive and a round.
- **Upload CSV results** (`register_no`, `outcome` where outcome is `cleared`, `not_cleared`, or `absent`):
  1. Click **Preview results** to see projected status changes, mismatches (including unknown or **withdrawn** students, which are blocked), and active applicants missing from the file.
  2. Click **Save**, then **Confirm save**.
- Statuses update automatically in one transaction:
  - `not_cleared` or `absent` in any round → **Not selected**
  - `cleared` the final round (with no failure/absence) → **Selected**
  - `cleared` a non-final round (with no failure/absence) → **Shortlisted**
  - `withdrawn` students are never overwritten.
- Correcting or deleting a result (or changing the final round) recalculates statuses and notifies affected students automatically.

### Prep (`/officer/prep`)
- Add preparation materials as either an `https://` link or an uploaded file (PDF, DOCX, XLSX, PNG, JPEG), tagged as **Aptitude**, **Technical**, or **Interview**. Delete outdated items when needed.

---

## 4. Super Admin

Super Admins can create, view, update, and delete everything in the portal across 5 sections: **Departments**, **Staff**, **Students**, **Placement** (Drives, Companies, Results, Prep), and **Activity log**. Every delete asks for confirmation naming the item and what it affects. Deleted items disappear from normal lists, while past applications, results, and activity logs stay intact.

### Departments (`/admin`)
- View courses grouped under **Aided** and **Unaided** with stream filters, student counts, and whether an active Staff Coordinator is assigned. Internal codes are hidden on every screen and generated automatically.
- Add or edit entries using **Department name**, **Course**, and **Aided** / **Unaided**. Active courses are unique on `(course name, stream)` regardless of department name so CSV imports are never ambiguous.
- Deleting a department is blocked until all active students and Staff Coordinators are moved to another course.

### Staff accounts (`/admin/staff`)
- Add **Placement Officers** and **Staff Coordinators** (one active Staff Coordinator per course). New accounts receive a single-use expiring activation link.
- Edit name, email, or course. Changing someone's email ends their sessions, cancels old links, and sends a new activation link to the new address.
- Deactivate (and confirm) to block sign-in and end active sessions. Once deactivated, click **Delete** (and confirm) to remove them from the staff list and free their email for reuse.
- You cannot delete your own account or the last Super Admin.

### Students (`/admin/students`)
- Create, search, and directly edit students (name, email, register number, course, batch year, optional CGPA, arrears, and active status). Old and new values are recorded in the activity log.
- Changing a student's email ends their sessions, cancels old links, and sends a new activation link to the new address.
- Deleting a student disables sign-in, frees **both** their email and register number for reuse, and keeps past applications and results intact.

### Placement (`/admin/placement`)
- Sub-tabs for **Drives** (with rounds), **Companies**, **Results**, and **Prep**.
- A company with active drives cannot be deleted until those drives are deleted.
- Deleting a published drive notifies registered students while keeping past application records.
- Deleting a round or a round result hides it from active lists, keeps the record for history, recalculates affected student statuses, and notifies students.
- Officers keep their ability to delete preparation materials and round results; all other deletes are Super Admin only.

### Activity log (`/admin/activity`)
- Strictly read-only and append-only (enforced in PostgreSQL—cannot be edited or deleted). Records every create, update, and delete with actor email, old/new changes, and India-time timestamps.
- Filter by exact action name (for example `student.updated`, `staff.deleted`, or `drive.deleted`).
