# Setup (dono apps: my-fast-downloader aur yt-downloader)

## 1. Render me Environment Variables (Settings -> Environment)
| Key | Value | Zaroori? |
|---|---|---|
| ADMIN_PASSWORD | admin panel ka password | haan |
| FIREBASE_SERVICE_ACCOUNT | Firebase service-account JSON (poora paste ya base64) | **haan** - iske bina server restart par saare access codes/orders/balance ud jayenge (Render free disk mit jaati hai) |
| CASHFREE_APP_ID, CASHFREE_SECRET_KEY | Cashfree PRODUCTION keys | INR payment ke liye |
| CASHFREE_ENV | PROD (default) ya TEST | optional |
| PUBLIC_API_URL | apni Render URL, jaise https://my-fast-downloader-7z8r.onrender.com | webhook ke liye (optional) |
| ETHERSCAN_API_KEY | free key | sirf BEP20 auto-verify ke liye |
| TRONGRID_API_KEY | free key | optional (TRC20 me limit se bachne ke liye) |
| RAPIDAPI_KEYS | key1,key2 | recommended (keys code se hata do) |

Firebase service account: Firebase Console -> Project settings -> Service accounts -> Generate new private key.
Firestore database create karo (Native mode). Dono apps ek hi Firebase project use kar sakte hain (data alag collection me jata hai: fd_* aur yt_*).

## 2. Admin panel (/admin)
- **Plans & Payments**: plans ke naam/days/INR/USD, referral %, minimum withdrawal, crypto networks (address + QR photo upload), sab yahin se.
- **Access Codes**: code generate / edit / expiry / block / delete.
- **Orders**: sab payments; pending crypto order ko manually Approve kar sakte ho.
- **Withdrawals**: referral withdrawal requests - paise bhejo, phir "Mark paid".
- Settings me: har download par ad (ab koi gap nahi), Telegram link (default https://t.me/UltimateAppHub), retention days.

## 3. Payments kaise chalte hain
- **INR**: Cashfree checkout -> wapas site par aate hi auto-verify -> access code screen par. Webhook backup bhi hai.
- **USD (crypto)**: user ko exact amount (jaise 2.492 USDT) dikhta hai; server har ~20 sec chain check karta hai (TRC20 / BEP20) aur match hote hi code deta hai.
- **Forgot code**: Order ID / UTR / blockchain Transaction ID daalo -> code wapas.

## 4. Deploy
- Render: `render-backend` folder (ya repo root - dono same hain) -> `npm install` -> `node server.js`
- Firebase: `firebase-site/public` ko deploy karo (frontend, API Render se aati hai).
- yt-downloader: alag Render service, usi tarah.
