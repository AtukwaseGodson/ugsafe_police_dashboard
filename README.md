# UGsafe Police Command Dashboard

Dark-themed React command center for Firebase Firestore incident reports.

## Setup

Install dependencies:

```bash
npm install
```

Create `.env` from the sample:

```bash
cp .env.example .env
```

Fill in your Firebase web app values in `.env`.

Run the app:

```bash
npm run dev
```

## Firebase Data

The dashboard listens to:

```txt
incidents
```

Recommended incident fields:

```js
{
  incidentType: "Robbery",
  confidenceScore: 0.92,
  latitude: 0.3476,
  longitude: 32.5825,
  evidenceBase64: "...",
  status: "Pending",
  createdAt: serverTimestamp()
}
```

The dashboard verifies police admins through:

```txt
policeadmins/{firebaseAuthUid}
```

Example admin document:

```js
{
  active: true,
  role: "admin"
}
```
