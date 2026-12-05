# Security Specification — SuryaBaffet.id Firestore

## 1. Data Invariants
1. Dokumen `/users/{userId}` hanya boleh dibaca, dibuat, dan diubah oleh pemilik akun terautentikasi yang terverifikasi (`request.auth.uid == userId && request.auth.token.email_verified == true`). PII (`email`) terisolasi ketat pada dokumen pemilik sendiri tanpa akses baca publik atau lintas akun.
2. Dokumen subkoleksi `/users/{userId}/trades/{tradeId}` tidak boleh ada tanpa dokumen induk `/users/{userId}` (Master Gate), dan wajib memiliki `uid == request.auth.uid == userId` serta `id == tradeId`.
3. Semua field identitas (`uid`, `id`) dan `createdAt` bersifat immutable setelah pembuatan. Semua `createdAt`/`updatedAt` wajib berasal dari `request.time`.
4. Field string dibatasi ukuran maksimal (`pair <= 32`, `notes <= 2000`, `id/uid <= 128`) dan field numerik dibatasi rentang wajar untuk mencegah penyalahgunaan payload.

## 2. The "Dirty Dozen" Adversarial Payloads (Harus Ditolak / PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Membaca atau menulis `/users/userA/trades/tr1` saat `request.auth == null`.
2. **Cross-User PII Read**: User B (`uidB`) mencoba `get` `/users/userA` untuk mencuri email & target akun User A.
3. **Cross-User Trade List**: User B (`uidB`) mencoba `list` `/users/userA/trades` atau query dengan `uid == 'userA'`.
4. **UID Spoofing on Create**: User A mencoba membuat `/users/userA/trades/tr1` dengan `uid: 'userB'`.
5. **Unverified Email Bypass**: Token auth dengan `email_verified: false` mencoba membuat atau mengubah trade/profil.
6. **Ghost Field / Shadow Update**: Mengirim field tambahan tak terdaftar seperti `isAdmin: true` atau `role: 'admin'` pada `/users/userA`.
7. **Orphan Subcollection Trade**: User A mencoba membuat `/users/userA/trades/tr1` sebelum `/users/userA` ada di database.
8. **ID Poisoning**: Mengirim `tradeId` sepanjang 1500 karakter atau mengandung karakter ilegal `/` / spasi pada path `{tradeId}`.
9. **Client Timestamp Forgery**: Mengirim `createdAt` atau `updatedAt` manual yang tidak sama dengan `request.time`.
10. **Immutable Field Mutation**: Mengubah `createdAt`, `uid`, atau `id` saat operasi `update` pada trade.
11. **Invalid Direction / Negative Target**: Mengirim `direction: 'Long'` (bukan `'Buy'`/`'Sell'`) atau `dailyTarget: -500`.
12. **Notes Payload Overflow**: Mengirim `notes` sepanjang `5000` karakter (> `2000`) pada `TradeRecord`.
