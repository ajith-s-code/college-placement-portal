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

### Prep
- Search and filter **Aptitude**, **Technical**, and **Interview** resources.
- Download uploaded files or click **Open link** (opens another website over HTTPS).

### Alerts
- View drive announcements and status updates (dates shown in India time like `5 Feb 2027, 5:00 pm`).
- Filter between **All** and **Unread**, mark individual alerts read, or click **Mark all read**.

### Profile
- Check your register number, course, batch year, CGPA, and arrears. *(These academic fields cannot be edited by students—contact the Placement Officer if something is wrong.)*
- Upload or replace your **resume (PDF only)**—visible only to you and Placement Officers (never Coordinators or other students).
- Click **Change password** to update your password and sign out any other devices.

---

## 2. Coordinator (Read-only, own course only)

Coordinators can track participation and results **only for their assigned course**. You cannot edit drives, students, or results, and you cannot view student resumes or other courses.

### Follow-up list (`/coordinator`)
- Shows your course name (Computer Science always displays **Aided** or **Unaided**), a **Read-only view** badge, and summary totals: Active students, Open drives, Registrations, and Selected.
- Each drive shows how many eligible students have registered and highlights pending follow-ups in amber (for example **4 not registered yet** on an open drive).

### Drive follow-up (`/coordinator/drives/:id`)
Click **View details** on any drive to see three tabs:
1. **Not registered** — eligible students from your course who have not applied yet (withdrawn students are marked **Withdrawn** so you can follow up).
2. **Registered** — everyone from your course who applied, with their current status and registration time.
3. **Results** — round-by-round outcomes (`Cleared`, `Not cleared`, `Absent`, or `Pending`) with the final round marked **(Final)**.

---

## 3. Placement Officer

The officer workspace is an efficient posting and results desk covering all courses.

### Companies (`/officer/companies`)
- Add and edit companies (optional website link must use `https://`). Search by name.

### Drives (`/officer`)
- Create draft drives linked to a company, with drive date, closing deadline, location, package details, minimum CGPA, maximum arrears, eligible batch years, and eligible courses.
- Eligible courses are grouped under **Aided** and **Unaided**, with **Select all** and **Clear** controls for each group. Only clean course names appear under the group headings.
- Open a drive to:
  - **Edit eligibility** (if a drive is already published, newly eligible students are automatically notified without duplicates).
  - Add or reorder **Rounds** (mark at most **one** final round, and it must be the highest-numbered round).
  - Upload **Attachments** (visible to officers, targeted-course coordinators, and eligible/applied students).
  - **Publish drive** — review the pre-publish warning (shows how many active students match and warns if `0` match or if no courses are selected), then click **Confirm publish**.
  - Close or cancel a drive when needed.

### Students (`/officer/students`)
- Search and browse students across courses and download their resumes (PDF).
- **Import students by CSV:**
  1. Upload a `.csv` file with columns: `name`, `email`, `register_no`, `department_code`, `batch_year`, `cgpa`, `arrears`.
  2. Click **Preview CSV** to check for duplicate emails, duplicate register numbers, invalid values, unknown course codes, or staff email collisions.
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

Super Admins manage campus structure, staff access, and the activity record.

### Departments (`/admin`)
- View courses grouped under **Aided** and **Unaided** with stream filters, student counts, and whether an active Coordinator is assigned.
- Add or edit courses (code, course name, and **Aided** / **Unaided** stream). Keep codes unique—the two B.Sc. Computer Science courses use separate codes (`A-CS` and `U-CS`).

### Staff accounts (`/admin/staff`)
- Add **Placement Officers** (campus-wide) and **Coordinators** (one active coordinator per course). New accounts automatically receive a single-use expiring activation link.
- Filter by role (**All**, **Officers**, **Coordinators**).
- Edit a staff member's name or reassign a Coordinator's course.
- Click **Resend link** for active accounts still marked **Pending activation**.
- Click **Deactivate** (and confirm) to block sign-in and immediately end all active sessions for that person. Click **Activate** to restore access.

### Activity log (`/admin/activity`)
- Review sensitive actions (department changes, staff changes, sign-ins, password resets, drive updates, CSV imports, result uploads) with actor email, details, and India-time timestamps.
- Filter by exact action name (for example `staff.created` or `department.updated`).
