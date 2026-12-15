# Omni-HR Automation

Vendor payroll reconciliation for OmniActive. Each month, pick a year and month, choose a vendor, upload that vendor's billing file plus its PF, ESIC and bank files (PDF, Excel, CSV or image, including scans), and run the reconciliation. The app checks every employee and shows a consolidated report across vendors.

Sign-in uses Microsoft Entra ID (the employee's Microsoft account).

---

## 1. Requirements

- Node.js 22 or newer (tested on Node 24)
- Windows, macOS or Linux

## 2. Install and run

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm start                   # http://localhost:3001
```

Create sample vendor files to try the app straight away:

```bash
npm run samples             # writes data/samples/*.xlsx and *.pdf
```

Run the tests:

```bash
npm test
```

## 3. Microsoft Entra sign-in (do this once the app is hosted)

1. Microsoft Entra admin center → **App registrations** → **New registration**.
   - Name: `Omni-HR Automation`
   - Supported account types: *Accounts in this organizational directory only*
2. Under **Authentication** → **Add a platform** → **Web**, add the redirect URI:
   - Local testing: `http://localhost:3001/auth/callback`
   - Hosted: `https://<your-domain>/auth/callback`
3. Under **Certificates & secrets**, create a client secret and copy its **Value**.
4. Under **API permissions**, Microsoft Graph delegated permissions `openid`, `profile`, `email` and `User.Read` are enough (the app asks for them by default).
5. Put these values in `.env`:

   ```
   ENTRA_TENANT_ID=<Directory (tenant) ID>
   ENTRA_CLIENT_ID=<Application (client) ID>
   ENTRA_CLIENT_SECRET=<secret value>
   ENTRA_REDIRECT_URI=https://<your-domain>/auth/callback
   ALLOWED_EMAIL_DOMAINS=omniactive.in        # optional, restricts who can sign in
   SESSION_SECRET=<long random text>
   NODE_ENV=production
   ```

Until these are filled in, the sign-in button explains that sign-in is not set up yet.

`AUTH_DEV_BYPASS=true` shows a "Local test sign-in" link so you can try the app without Microsoft. It is ignored when `NODE_ENV=production`, but do not leave it on anywhere that is reachable by other people.

## 4. How a run works

For each billing employee (one row per employee in the vendor's billing Excel):

| Check | Matched by | Difference |
|---|---|---|
| **PF** | UAN, or the employee name when the billing file has no UAN | *PF (Vendor)* (employee PF column in the billing) minus *PF (Income Tax)* (employee share in the PF statement) |
| **ESIC** | ESIC / IP number, or the employee name when the billing file has no IP number | *ESIC (Vendor)* (employee ESIC column in the billing) minus *ESIC (IP Contribution)* (IP contribution in the ESIC statement) |
| **Bank** | Employee name (bank statements have no UAN) | *Net salary* (Net Salary column in the billing) minus *Total Wages* (amount in the bank statement) |

**Name matching for PF and ESIC.** When a billing row has no UAN (or no IP number), the employee's name is used to find the statement entry. Only a single exact or very close name match is accepted. If two statement entries share the name, the row shows *Name ambiguous* and no value is guessed. Rows matched this way are counted in the run warnings so you can check them.

**Name matching for the bank statement.** Names are normalised (case, extra spaces, titles such as Mr/Smt removed, punctuation removed) and compared in several ways (letter-level, word order, initials). Then:

- Exact match → matched automatically.
- A very close spelling (for example MOHAMMED / MOHAMMAD) → matched automatically and shown as *Spelling corrected*. You can change it on the Review tab.
- Anything less certain (for example ANITA / ANITHA) → a **Name mismatch** review item lists the closest bank names. You choose one, or choose *Not in bank statement*.
- A name that appears more than once in the bank statement, or more than once in the billing file → a **Repeated name** review item lists each entry with its account number (last four digits) and initials, so you can choose the right one for each UAN.

A run finishes as **Complete** only when every review item has a decision. Decisions are saved with the run, so a re-run keeps them until a file is replaced.

## 5. Vendor file layouts

Vendors change their layouts, so the app looks for column names rather than fixed positions:

- **Billing** (required): needs an employee name column. Also reads Employee ID (including *E.Code*), UAN, ESIC number, the employee PF and ESIC amounts, and Net Salary (also *Net Pay*, *Net Payment*). Employer columns (*Employer PF 13%*, *Empolyer ESIC 3.25%*) are ignored. The header can be on any row near the top, and it can be split over two rows (a group title above the column names).
- **PF statement**: UAN and the employee share (EE). For a PDF with no header row, it reads the standard EPFO ECR layout: UAN, name, then the amounts, with the EPF contribution as the fifth amount after the name.
- **ESIC statement**: IP number and IP contribution. For a PDF with no header row, it reads the standard ESIC monthly statement layout: IP number, name, days, total wages, IP contribution.
- **Bank statement**: employee name and amount. It prefers a column called *Total Wages*, then a plain *Total*, *Net Pay*, *Amount*, *Payable*. A spreadsheet with no name and amount header is rejected with the headers it saw, rather than guessed.

**Accepted formats (every slot):** PDF (with text or scanned), Excel (XLSX, XLSM, XLS, ODS), CSV, TSV, and images (PNG, JPG, TIFF, BMP, WEBP).

**Scanned files are read with OCR.** A PDF page with no text layer, or an image, is read locally with Tesseract (nothing is sent to an outside service). Words are grouped back into rows and then parsed the same way as other files. OCR is slower than reading text: expect a few seconds per page. Results are cached beside the uploaded file (`<file>.ocr.json`), so RUN does not repeat the OCR. The first OCR run downloads the English language data (about 10 MB) into `data/ocr-lang`, so it needs internet access once. OCR accuracy depends on scan quality. Check the **Workspace** page after upload: the format shows *(OCR)* and the columns read are listed.

If a file cannot be read, the upload is rejected with a message such as *"Billing file: could not find an employee name column. Headers seen: …"*. The **Workspace** page shows which columns were read from each file, so a wrong match is easy to spot.

> **Please check the first real files.** The PDF layouts above are the standard EPFO/ESIC formats. If a vendor's PDF differs, the app will say so at upload. Send me a sample and I will add the layout.

## 6. Result columns

Matches the approved report layout:

Employee Id · Employee Name · UAN · ESIC · PF (Vendor) · PF (Income Tax) · Difference · ESIC (Vendor) · ESIC (IP Contribution) · Difference · Net Salary · Total Wages · Difference

*PF (Income Tax)* holds the employee share from the PF statement. Every difference is the billing (vendor) figure minus the statement figure, so a positive value means the billing file is higher. Rename labels in `lib/exporter.js` and `public/assets/app.js` if you prefer other wording.

Excel exports: **Export Excel** on a run gives three sheets (Reconciliation, Review decisions, Summary). **Consolidated report** exports every vendor's latest run for the month, with a Vendor column.

## 7. Where data is stored

- `data/db.json`: vendors, uploaded-file details, runs and decisions
- `data/uploads/<YYYY-MM>/<vendor id>/`: the uploaded files

Back up the whole `data/` folder. Set `DATA_DIR` in `.env` to move it.

## 8. Project layout

```
server.js               Express server, API routes, uploads and exports
lib/auth.js             Microsoft Entra sign-in (OpenID Connect with PKCE)
lib/tables.js           Reads PDF, Excel, CSV and image files; finds columns by name
lib/ocr.js              OCR for scanned PDFs and images (Tesseract, local)
lib/names.js            Name normalising and fuzzy similarity
lib/reconcile.js        The reconciliation rules and review items
lib/exporter.js         Excel exports
lib/store.js            JSON database with safe writes
public/login.html       Sign-in page
public/app.html         App shell
public/assets/          Styles, front-end script, logo
scripts/make-samples.mjs  Creates sample vendor files for testing
tests/core.test.mjs     Unit tests for matching and reconciliation
```

## 9. Before going live

- **Session store.** Sessions use the in-memory store, so they reset when the app restarts. For a shared server, add a session store (for example `connect-sqlite3` or Redis).
- **HTTPS.** Run behind HTTPS so the session cookie is marked secure (the app does this when `NODE_ENV=production`).
- **Backups.** Schedule a copy of `data/` (the database and uploaded files).
- **Test with real vendor files.** Run one vendor for a past month and compare the result with what the team already reconciles by hand before relying on it.
