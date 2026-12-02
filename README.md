# WhatsApp Inbox

Frontend WhatsApp Inbox berbasis **Vite + React + TypeScript** dengan Supabase dan Meta WhatsApp Cloud API melalui Supabase Edge Functions.

## Technology Stack

- Vite 7
- React 19
- TypeScript 5
- React Router 7
- Supabase JavaScript Client
- Supabase Edge Functions dan Realtime Broadcast
- GitHub Pages

## Setup

Persyaratan: Node.js 22 dan npm.

```bash
npm ci
npm run dev
```

Konfigurasi URL project dan Supabase publishable key ditetapkan langsung pada `src/lib/supabase/client.ts`. Tidak diperlukan file `.env` atau Vite environment variables.

Publishable key memang dirancang untuk digunakan di browser. Jangan pernah memasukkan Supabase `service_role` key, secret API key, atau `WHATSAPP_ACCESS_TOKEN` ke frontend.

## Inbox Data Architecture

- Akun aktif dibaca langsung dari `whatsapp_settings`; aplikasi mengharapkan tepat satu baris `is_active = true`.
- Daftar kontak dibaca langsung dari `whatsapp_contacts`.
- Pesan dibaca langsung dari `whatsapp_messages`.
- Status pesan dibaca melalui relasi `whatsapp_message_statuses`.
- Metadata lampiran dibaca melalui relasi `whatsapp_message_media`.
- Semua query data Inbox dibatasi oleh `account_id` akun aktif.
- `src/features/inbox/api.ts` menjadi adapter antara row database dan tipe data UI. Komponen tidak mengonsumsi row database mentah.
- Pagination menggunakan cursor gabungan timestamp dan UUID agar baris dengan timestamp sama tidak terlewat.
- Pencarian kontak dan isi pesan dilakukan melalui query Supabase, bukan dengan mengunduh seluruh daftar percakapan ke browser.
- Tidak ada polling berkala.

### Realtime

Frontend berlangganan Supabase Broadcast:

- Channel: `whatsapp-inbox`
- Event: `inbox_update`

Broadcast hanya menjadi pemicu untuk mengambil ulang data terbaru dari tabel. Sumber kebenaran tetap data Supabase.

Tabel inti juga tercantum dalam publikasi `supabase_realtime`; UI saat ini menggunakan Broadcast dari backend sebagai mekanisme notifikasi.

### Media

Metadata media dibaca langsung dari `whatsapp_message_media`. Byte media ditampilkan melalui Edge Function `whatsapp-media`, yang mengambil objek dari penyimpanan privat. Frontend tidak mengakses `whatsapp_media_assets` secara langsung.

## Public Access Model

Aplikasi ini sengaja tidak menggunakan Supabase Auth atau login.

Lima tabel inti berikut saat ini memiliki RLS aktif dan policy publik dengan operasi `ALL` (`SELECT`, `INSERT`, `UPDATE`, dan `DELETE`):

- `whatsapp_settings`
- `whatsapp_contacts`
- `whatsapp_messages`
- `whatsapp_message_statuses`
- `whatsapp_message_media`

Artinya, siapa pun yang memiliki URL project dan publishable key dapat membaca, menambah, mengubah, atau menghapus data pada tabel-tabel tersebut. Filter `account_id` dan `is_active` pada aplikasi adalah filter query, bukan batas keamanan. Jangan gunakan konfigurasi ini untuk data yang harus dirahasiakan.

Tabel internal `whatsapp_media_assets` dan `whatsapp_webhook_status_events` tetap tidak dapat diakses klien dan hanya digunakan backend.

## Sending Messages

- Pesan teks dan pesan interaktif dikirim melalui `whatsapp-send-message`.
- Media dikirim melalui `whatsapp-send-media`.
- Frontend tidak melakukan INSERT langsung untuk berpura-pura mengirim pesan ke Meta.
- Webhook tetap menjadi sumber pembaruan status pesan.
- Idempotensi, validasi jendela 24 jam, status pending, dan hasil Meta tetap ditangani backend.

## Edge Function Lifecycle

Frontend tidak lagi memanggil `whatsapp-get-inbox` untuk daftar maupun detail percakapan.

Fungsi tersebut masih aktif di Supabase untuk menghindari penghapusan yang berdampak pada konsumen di luar repository ini. Penghapusan hanya boleh dilakukan setelah seluruh konsumen lain diperiksa dan tidak ada dependensi tersisa.

Edge Functions yang tetap digunakan frontend:

- `whatsapp-send-message`
- `whatsapp-send-media`
- `whatsapp-media` (pengambilan byte media)

Backend lain seperti `whatsapp-webhook` tetap menjadi bagian dari sistem WhatsApp dan tidak diubah oleh pekerjaan frontend ini.

## Core Database Tables

Kontrak schema dipertahankan. Tidak ada tabel atau kolom yang dibuat, diubah, atau dihapus oleh implementasi frontend ini.

- `whatsapp_settings`
- `whatsapp_contacts`
- `whatsapp_messages`
- `whatsapp_message_statuses`
- `whatsapp_message_media`

Tabel internal:

- `whatsapp_media_assets`
- `whatsapp_webhook_status_events`

## Validation

```bash
npm ci
npm run typecheck
npm run build
npm run preview
```

GitHub Actions menjalankan typecheck dan production build pada Pull Request yang menargetkan `main`.

## Deployment — GitHub Pages

- URL: [https://gantulu677.github.io/whatsapp/](https://gantulu677.github.io/whatsapp/)
- Vite base path: `/whatsapp/`.
- React Router menggunakan basename `/whatsapp`.
- Workflow `.github/workflows/deploy-pages.yml` menerbitkan aplikasi setelah perubahan masuk ke `main`.
- Workflow menyalin `index.html` menjadi `404.html` agar deep link React Router tetap dapat dimuat saat halaman dibuka langsung atau di-refresh.
- Pull Request hanya menjalankan validasi; deployment produksi berjalan setelah merge ke `main`.

## Repository Workflow

Semua perubahan diajukan melalui branch terpisah dan Pull Request ke `main`. Merge ke `main` dan perubahan Supabase/Edge Function memerlukan persetujuan eksplisit terpisah.

