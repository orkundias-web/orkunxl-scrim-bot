# OrkunXL Bot · SAT Hızlı Reji (Exon 2.0)

**SAT Organization** için geliştirilen **sıfır maliyetli (API zorunluluğu olmayan)**, herkesin 15 saniyede kullanabileceği PUBG Mobile Emülatör Scrim & Turnuva otomasyonudur.

## Özellikler
- **Exon 2.0 Sade Discord Botu (`.` komutları):**
  - **Komutsuz Logo Yükleme:** `#logo-yükleme` kanalına `TAKIM ADI` + görsel atan takımlar otomatik kaydedilir.
  - `.yardım` — Butonlu Türkçe yardım menüsü
  - `.kanal-ayarla <slot|livescore|result|pass|logo> #kanal` & `.rol-ayarla @ID PASS`
  - `.pass #kanal [@rol]` — Check-in emojisi atan takımları otomatik slota alır ve rol verir
  - `.slot` / `.slot2` — Kırmızı Slot PNG (`#3–#22` logolu) + tarih/saat/harita + ek slot metinleri + kırmızı çubuk doğrudan `#scrim-slot` kanalına
  - `.livescore` / `.livescore2` — Mor/Turkuaz LiveScore PNG + `WİN: <TAKIM> @ID PASS` + renkli çubuk doğrudan `#scrim-livescore` kanalına
  - `.result` / `.result2` — Kırmızı Final Result PNG (logolu) + İlk 3 Takım + kırmızı çubuk doğrudan `#scrim-result` kanalına
  - `.odaşifre <şifre>` / `.oda <maç_no> <oda_id> [#kanal]` / `.rolal @rol` / `.kilitle` / `.kilitaç`
- **SAT Hızlı Reji Web Arayüzü (`http://localhost:3000`):**
  - 4 sade sekme: `Hızlı Maç Girişi`, `Slot & Oda`, `Takımlar & Logolar`, `Bot & Kanal Ayarları`
  - Klavye-hızlı giriş (`Enter` alt satıra atlar), 1 saniyede metin yapıştır, tek tık PNG indir & Discord'a yayınla
- **OBS Canlı Yayın Overlay (`http://localhost:3000/overlay.html`):**
  - WebSocket üzerinden sıfır yenilemeyle `1920×1080` şeffaf Browser Source

## Lokal Çalıştırma
```bash
npm install
# .env dosyasına DISCORD_TOKEN yapıştırın (opsiyonel; token olmadan da Reji lokal çalışır)
npm run dev
```

## GitHub'a Yükleme (Güvenli)
`.gitignore` otomatik olarak `.env`, `data/` ve `out/` klasörlerini korur; token ve yerel veriler Git'e gitmez.
```bash
git remote add origin https://github.com/<KULLANICI_ADIN>/sat-scrim-studio.git
git branch -M main
git push -u origin main
```

## Cloudflare ile Yayın & Depolama Rehberi
1. **Cloudflare Tunnel (En Kolay — Ücretsiz Sabit URL):**
   - `cloudflared tunnel --url http://localhost:3000` (veya kalıcı domain `reji.satorg.com` için `cloudflared tunnel run`).
   - Böylece yayıncılar/moderatörler `https://reji.satorg.com` üzerinden Hızlı Reji'ye ve `https://reji.satorg.com/overlay.html` OBS Overlay'ine bağlanabilir.
2. **Cloudflare R2 (Ücretsiz Logo/PNG Arşivi):**
   - Takım logoları ve üretilen maç PNG'leri S3 uyumlu R2 bucket'ına yedeklenebilir (10 GB ücretsiz/ay).
3. **Türkiye Discord Engeli Notu:**
   - Hızlı Reji paneli ve OBS Overlay Türkiye'de VPN'siz çalışır; Discord Botu'nun 7/24 kesintisiz bağlanması için yurtdışı ucuz bir VPS'te (ör. Hetzner Almanya ~€5–6/ay) aynı Git reposunu `git pull && npm run dev` ile çalıştırmanız önerilir.
