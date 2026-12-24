# Pocketry Database Schema (Cloud Firestore)

Region: `asia-south1 (Mumbai)` · Strict path-based multi-tenant isolation enforced by `database/firestore.rules`.

## Collections

### 1. `/users/{userId}/expenses/{expenseId}`
- **Document ID:** `^[a-zA-Z0-9_-]{1,80}$`
- **Required fields:**
  - `amount` (`number`, `> 0 && <= 1,000,000,000`)
  - `place` (`string`, `1..80`, non-whitespace)
  - `category` (`string`, ID regex)
  - `date` (`string`, `YYYY-MM-DD`)
  - `payment` (`string`, enum: `UPI | Cash | Card | Bank | Wallet`)
  - `note` (`string`, `0..160`)
  - `createdAt` (`number`, epoch ms, **immutable on update**)
  - `updatedAt` (`number`, epoch ms)
- **Optional fields:**
  - `time` (`string`, `""` or 24h `HH:MM`)

### 2. `/users/{userId}/categories/{categoryId}`
- **Exact fields:** `name` (`1..24`), `emoji` (`1..8`), `color` (`#RRGGBB`), `order` (`0..10000`)

### 3. `/users/{userId}/meta/settings`
- **Exact fields:** `currency` (`₹ | $ | € | £ | AED`), `monthlyBudget` (`0..1e9`), `theme` (`light | dark`), `lastBackupAt` (`null | ISO string`), `installDismissed` (`bool`), `hideAmounts` (`bool`), `updatedAt` (epoch ms)
- **Delete:** Denied (`allow delete: if false`)

## Device-Local Storage (Not Synced to Firestore)
- IndexedDB per UID: `PocketryDB_u_<uid>` (expenses, categories, settings, local profile)
- `localStorage` device-only flags:
  - `pocketry_today_widget_enabled` (floating Today's Spend widget per device)
  - `pocketry_perm_camera` / `pocketry_perm_gallery`
  - `pocketry_pending_upserts_<uid>`, `pocketry_pending_deletes_<uid>`, `pocketry_pending_settings_<uid>`

## Backend In-Memory Cache (Upstash Redis — Optional, Fail-Open)
Configured via `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (zero raw PII or image bytes stored):
- `rl:min:<sha256(ip)>:<epochMin>` — Burst rate limit (default `8/min`, TTL `120s`)
- `rl:day:<sha256(ip)>:<YYYY-MM-DD>` — Daily AI quota guard (default `30/day`, TTL `90000s`)
- `ocr:v1:<sha256(date|mime|cats|img)>` — Cache-aside extracted JSON only (TTL `86400s` / 24h)
