# Millea — Discord Music Bot

Bot musik Discord berbasis Node.js dengan antrean terpisah per server, kontrol slash command dan tombol, dashboard status lokal, pengaturan volume, loop, autoplay, serta mode 24/7 yang mencoba menyambung kembali setelah proses restart.

## Batasan sumber audio

URL stream audio langsung hanya diterima dari hostname HTTPS yang Anda masukkan ke `ALLOWED_AUDIO_HOSTS`. Link YouTube, SoundCloud, dan Spotify diproses melalui dukungan khusus bot, bukan sebagai stream langsung; playlist YouTube memerlukan `YOUTUBE_API_KEY` agar seluruh daftar dapat dibaca dengan andal. Gunakan hanya sumber dan konten yang memang mengizinkan pemutaran ulang; bot tidak melewati proteksi platform.

## Persiapan

1. Instal Node.js 20.11 atau lebih baru.
2. Buat aplikasi dan bot di [Discord Developer Portal](https://discord.com/developers/applications), lalu salin token bot dan Application ID.
3. Undang bot memakai OAuth2 scope `bot` dan `applications.commands`, dengan izin minimum: View Channels, Send Messages, Embed Links, Read Message History, Connect, dan Speak.
4. Salin `.env.example` menjadi `.env`, lalu isi:

   ```env
   DISCORD_TOKEN=token_bot_anda
   CLIENT_ID=application_id_anda
   ALLOWED_AUDIO_HOSTS=radio.domain-anda.com,cdn.domain-anda.com
   ```

   Masukkan hostname persis dan hanya host yang Anda percaya/berwenang gunakan. Jangan bagikan token dan jangan masukkan `.env` ke repository.

## Menjalankan di Windows

Di terminal pada folder proyek:

```powershell
npm install
npm run deploy
npm start
```

Slash command global mungkin perlu beberapa menit untuk muncul. Untuk pengujian lebih cepat, isi `GUILD_ID` di `.env` dengan ID server uji sebelum menjalankan `npm run deploy`; hapus lagi untuk mendaftarkan command global.

Dashboard status tersedia di `http://127.0.0.1:3000`. Untuk memakai panel pengaturan server (volume, autoplay, dan loop), isi `DASHBOARD_TOKEN` dengan nilai acak yang panjang di `.env`, lalu masukkan token tersebut pada dashboard. Token diperlukan untuk API pengaturan; saat `DASHBOARD_HOST` bukan alamat loopback, aplikasi menolak start jika token belum disetel. Jangan paparkan dashboard ke internet tanpa HTTPS dan perlindungan tambahan.

## Perintah bot

- `/play query:<judul atau link>` — putar lagu dari YouTube, SoundCloud, Spotify, Deezer, atau judul lagu.
- `/pause`, `/resume`, `/skip`, `/stop`
- `/queue`, `/nowplaying`, `/volume level:<0-100>`
- `/profile [user]` — total waktu mendengarkan, jumlah lagu dimulai, dan lagu teratas di server ini. `mprofile [@user]` tersedia sebagai prefix.
- `/autoplay aktif:<true|false>` — mengulang lagu terakhir ketika antrean habis.
- `/loop mode:<off|track|queue>` — loop mati, satu lagu, atau seluruh antrean. Default server baru: `queue`.
- `/247 aktif:<true|false>` — menyimpan voice channel untuk dicoba sambungkan kembali saat bot restart.
- `/spotify url:<link>` — putar playlist/album/track Spotify *(playlist & album publik langsung didukung).*
- Prefix chat: `mp`, `m`, `sp`, `ml`, `mpause`, `mresume`, `mskip`, `mn`, `mstop`, `mnp`, `mqueue`, `mq`, `mhelp`, `mh`.

### SoundCloud

Putar track atau playlist/mix SoundCloud publik dengan mengirim `mp <link>` atau memakai `/play` lalu menempel link pada opsi `query`. Link pendek SoundCloud juga didukung. Maksimal 100 track dari playlist ditambahkan ke antrean.

### Spotify (playlist, album, dan track publik)

Playlist, album, dan track Spotify publik dapat diputar langsung tanpa konfigurasi tambahan (mendukung link `open.spotify.com`, `spotify.link` / `spoti.fi`, maupun URI `spotify:playlist:...`, maksimal 100 lagu per playlist):

- `mp https://open.spotify.com/playlist/xxxx` → putar seluruh playlist (maks 100 lagu)
- `mp https://open.spotify.com/album/xxxx` → putar album
- `mp https://open.spotify.com/track/xxxx` → putar track
- `/spotify url:<link>` → sama, via slash command
- `sp https://open.spotify.com/playlist/xxxx` → prefix cepat

Secara opsional, Anda dapat mengisi `SPOTIFY_CLIENT_ID` dan `SPOTIFY_CLIENT_SECRET` di `.env` dari [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard); jika Spotify Web API tidak tersedia atau menolak akses, bot otomatis mengambil metadata playlist/album dari halaman embed publik Spotify.

Audio diputar lewat YouTube (bukan stream Spotify langsung) karena Spotify tidak menyediakan stream audio publik untuk pemutaran ulang.

### Playlist YouTube (opsional, butuh API key)

Untuk putar playlist YouTube (`mp <link playlist>` atau `/play <link playlist>`):

1. Buka [console.cloud.google.com](https://console.cloud.google.com) → buat project (atau pakai yang sudah ada)
2. **APIs & Services** → **Library** → cari **YouTube Data API v3** → **Enable**
3. **APIs & Services** → **Credentials** → **Create credentials** → **API key** → copy
4. Isi di `.env`:

   ```env
   YOUTUBE_API_KEY=AIzaSy...
   ```

5. Restart bot. Setelah itu:
   - Salin link playlist dari YouTube, lalu kirim `mp <link playlist>` atau buka `/play` dan tempel link pada opsi `query`.

> Tanpa `YOUTUBE_API_KEY`, bot masih bisa scrape beberapa playlist, tapi karena YouTube memuat daftar video secara lazy-load, hasil scrape sering kosong. API key adalah cara yang andal.

#### Cara menambahkan playlist

1. Salin link playlist YouTube, bukan link satu video. Bentuk linknya seperti:
   `https://www.youtube.com/playlist?list=ID_PLAYLIST_KAMU`
2. Di server Discord, jalankan `/play` lalu tempel link ke opsi `query`, atau salin command ini dan ganti ID playlist:

   ```text
   mp https://www.youtube.com/playlist?list=ID_PLAYLIST_KAMU
   ```

Bot menambahkan maksimal 100 lagu dari playlist ke antrean. Untuk membaca daftar video dengan andal, pastikan `YOUTUBE_API_KEY` sudah diatur di hosting.

Pengguna harus berada di voice channel yang sama untuk memakai kontrol pemutaran. Antrean dibatasi 100 lagu per server.

Statistik profil disimpan di `data/music-profiles.json`, dipisahkan per server dan pengguna, dan mulai dihitung setelah fitur aktif. Waktu mendengarkan hanya bertambah saat audio benar-benar diputar (waktu jeda tidak dihitung) dan dikreditkan kepada pengguna yang meminta lagu.

## Hosting 24/7 dengan Docker

Pastikan `.env` sudah diisi (termasuk `DASHBOARD_TOKEN`, karena container bind ke `0.0.0.0`), lalu jalankan:

```powershell
docker compose up -d --build
docker compose logs -f
```

Restart policy `unless-stopped` akan menjalankan ulang container setelah proses/host restart; volume menyimpan konfigurasi mode 24/7 per server. Ketersediaan tetap bergantung pada hosting, koneksi internet, izin Discord, dan ketersediaan sumber audio.

### Hosting dengan Startup Command terkunci

Kalau panel hosting tidak mengizinkan mengubah Startup Command, bot tetap menyinkronkan sendiri dari GitHub saat start dan memeriksa branch `main` setiap 60 detik. Push baru akan diambil lalu bot restart otomatis. Pastikan environment `SERVER_MEMORY` atau `AUTO_UPDATE=1` tersedia, `git` terpasang, dan entrypoint menjalankan `src/index.js`. Sinkronisasi mengarahkan `origin` ke repo GitHub ini dan mengganti file kode lokal dengan branch `main`; file `.env` dan data tetap tersimpan karena dikecualikan Git.

Pastikan repo hosting sudah pernah clone dari `https://github.com/ElangAZ/bot-music-dc.git` atau folder di-reinstall kosong agar clone awal memakai repo yang benar.

## Pengembangan dan pengujian

```powershell
npm test
```

Dashboard menggunakan token bearer sederhana, bukan login Discord OAuth2. Untuk penggunaan publik, tambahkan OAuth2 Discord, HTTPS, dan kontrol akses yang sesuai sebelum mengekspos dashboard ke jaringan publik.
